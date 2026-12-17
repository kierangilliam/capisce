use app::services::transforms::Transform;
use app::services::transforms::rendered::RenderedFile;
use app::services::transforms::sandbox::{TransformSpec, run_transform};
use serde_json::{Value, json};

const SOURCE: &str = r#"package billing

import (
	"errors"
	"fmt"

	"example.com/shop/orders"
)

var ErrTooLarge = errors.New("refund is larger than the order")

// Service refunds orders.
type Service struct {
	store orders.Store
	log   []string
}

// Refund pays back part of an order.
func (s *Service) Refund(id string, amount int) (*orders.Order, error) {
	order, err := s.store.Load(id)
	if err != nil {
		return nil, fmt.Errorf("load %s: %w", id, err)
	}
	if amount > order.Total {
		return nil, ErrTooLarge
	}
	if err := orders.Refund(order, amount); err != nil {
		return nil, err
	}
	for _, line := range order.Lines {
		s.log = append(s.log, line.Name)
	}
	switch order.Status {
	case "paid", "shipped":
		order.Status = "refunded"
	default:
		return nil, fmt.Errorf("cannot refund a %s order", order.Status)
	}
	return order, nil
}
"#;

fn spec(options: Value) -> TransformSpec<'static> {
    TransformSpec {
        preset: Some("go"),
        options: options.as_object().cloned().unwrap_or_default(),
        ..TransformSpec::default()
    }
}

fn render(source: &str, flavor: &str) -> RenderedFile {
    run_transform(source, "billing/refund.go", &spec(json!({ "flavor": flavor })))
        .expect("transform should succeed")
        .rendered
        .expect("preset should produce structured output")
}

fn text(source: &str, flavor: &str) -> String {
    render(source, flavor).text()
}

#[test]
fn go_files_use_the_go_preset_by_default() {
    assert!(matches!(
        Transform::default_for_path("internal/billing/refund.go"),
        Transform::Preset { name, .. } if name == "go"
    ));
}

#[test]
fn propagated_errors_collapse_into_the_call_in_every_flavor() {
    let python = text(SOURCE, "python");
    assert!(
        python.contains("        order = self.store.Load(id)\n        if amount"),
        "{python}"
    );
    assert!(python.contains("        orders.Refund(order, amount)\n"), "{python}");
    assert!(python.contains("raise ErrTooLarge"), "{python}");
    assert!(
        python.contains("return order\n") || python.ends_with("return order"),
        "{python}"
    );
    assert!(!python.contains("err "), "{python}");

    let typescript = text(SOURCE, "typescript");
    assert!(
        typescript.contains("const order = this.store.Load(id)\n"),
        "{typescript}"
    );
    assert!(typescript.contains("throw ErrTooLarge"), "{typescript}");
    assert!(!typescript.contains("err "), "{typescript}");

    let php = text(SOURCE, "php");
    assert!(php.contains("$order = $this->store->Load($id);"), "{php}");
    assert!(php.contains("orders\\Refund($order, $amount);"), "{php}");
    assert!(!php.contains("$err"), "{php}");
}

#[test]
fn error_branches_that_do_something_else_are_kept() {
    let source = "package web\n\nfunc handle(w Writer) {\n\tuser, err := load()\n\tif err != nil {\n\t\tlog.Printf(\"load: %v\", err)\n\t\treturn\n\t}\n\tshow(w, user)\n}\n";
    let python = text(source, "python");
    assert!(
        python.contains(
            "user, err = load()\n    if err is not None:\n        log.Printf(f\"load: {err}\")\n        return"
        ),
        "{python}"
    );
    let php = text(source, "php");
    assert!(php.contains("if ($err !== null) {"), "{php}");
}

#[test]
fn methods_render_inside_their_receiver_type() {
    let python = text(SOURCE, "python");
    assert!(python.contains("impl Service:\n    # Refund pays back part of an order.\n    func Refund(self, id: str, amount: int) -> orders.Order:"), "{python}");

    let typescript = text(SOURCE, "typescript");
    assert!(typescript.contains("impl Service {"), "{typescript}");
    assert!(
        typescript.contains("    Refund(id: string, amount: number): orders.Order {"),
        "{typescript}"
    );

    let php = text(SOURCE, "php");
    assert!(
        php.contains("    public function Refund(string $id, int $amount): orders\\Order {"),
        "{php}"
    );
}

#[test]
fn structs_interfaces_and_enums_become_declarations() {
    let source = "package p\n\ntype Kind int\n\nconst (\n\tKindCard Kind = iota\n\tKindBank\n)\n\ntype Store interface {\n\tLoad(id string) (*Order, error)\n}\n\ntype Order struct {\n\tBase\n\tID    string\n\tLines []Line\n\tTags  map[string]bool\n}\n";
    let python = text(source, "python");
    assert!(python.contains("enum Kind:\n    KindCard\n    KindBank"), "{python}");
    assert!(!python.contains("Kind = int"), "{python}");
    assert!(
        python.contains("interface Store:\n    func Load(self, id: str) -> Order: ..."),
        "{python}"
    );
    assert!(
        python.contains("struct Order(Base):\n    ID: str\n    Lines: list[Line]\n    Tags: dict[str, bool]"),
        "{python}"
    );

    let typescript = text(source, "typescript");
    assert!(
        typescript.contains("interface Store {\n    Load(id: string): Order\n}"),
        "{typescript}"
    );
    assert!(
        typescript.contains(
            "struct Order extends Base {\n    ID: string\n    Lines: Line[]\n    Tags: Map<string, boolean>\n}"
        ),
        "{typescript}"
    );
}

#[test]
fn range_loops_and_switches_read_naturally() {
    let python = text(SOURCE, "python");
    assert!(
        python.contains("for line in order.Lines:\n            self.log.append(line.Name)"),
        "{python}"
    );
    assert!(
        python.contains("match order.Status:\n            case \"paid\" | \"shipped\":"),
        "{python}"
    );
    assert!(
        python.contains("raise fmt.Errorf(f\"cannot refund a {order.Status} order\")"),
        "{python}"
    );

    let typescript = text(SOURCE, "typescript");
    assert!(
        typescript.contains("for (const line of order.Lines) {\n            this.log.push(line.Name)"),
        "{typescript}"
    );
    assert!(typescript.contains("case \"paid\":\n            case \"shipped\":\n                order.Status = \"refunded\"\n                break"), "{typescript}");

    let php = text(SOURCE, "php");
    assert!(
        php.contains("foreach ($order->Lines as $line) {\n            $this->log[] = $line->Name;"),
        "{php}"
    );

    let source = "package p\n\nfunc f(m map[string]int, xs []int) {\n\tfor k, v := range m {\n\t\tuse(k, v)\n\t}\n\tfor i := 0; i < len(xs); i++ {\n\t\tuse(i)\n\t}\n\tfor {\n\t\tbreak\n\t}\n}\n";
    let python = text(source, "python");
    assert!(python.contains("for k, v in m.items():"), "{python}");
    assert!(python.contains("for i in range(0, len(xs)):"), "{python}");
    assert!(python.contains("while True:"), "{python}");
    let php = text(source, "php");
    assert!(php.contains("foreach ($m as $k => $v) {"), "{php}");
}

#[test]
fn lines_items_and_imports_are_mapped() {
    let rendered = render(SOURCE, "python");
    let refund = rendered
        .lines
        .iter()
        .find(|line| line.text.contains("func Refund"))
        .unwrap();
    assert_eq!(refund.source_line, 19);
    assert!(
        refund
            .refs
            .iter()
            .any(|reference| reference.name == "Order" && reference.written_path == "orders::Order")
    );
    let load = rendered
        .lines
        .iter()
        .find(|line| line.text.contains("self.store.Load"))
        .unwrap();
    assert_eq!(load.source_line, 20);

    let items: Vec<(&str, &str)> = rendered
        .items
        .iter()
        .map(|item| (item.kind.as_str(), item.name.as_str()))
        .collect();
    assert_eq!(
        items,
        [
            ("var", "ErrTooLarge"),
            ("type", "Service"),
            ("impl", "Service"),
            ("method", "Refund")
        ]
    );
    let method = &rendered.items[3];
    assert_eq!(method.parent, Some(rendered.items[2].id));
    assert_eq!((method.start_line, method.end_line), (18, 40));
    assert_eq!(
        rendered.uses.names.get("orders").map(String::as_str),
        Some("example.com/shop/orders")
    );
    assert_eq!(rendered.uses.names.get("fmt").map(String::as_str), Some("fmt"));
}

#[test]
fn parameter_types_option_hides_types() {
    let untyped = run_transform(SOURCE, "refund.go", &spec(json!({ "parameter_types": false })))
        .unwrap()
        .rendered
        .unwrap()
        .text();
    assert!(
        untyped.contains("func Refund(self, id, amount) -> orders.Order:"),
        "{untyped}"
    );
}

#[test]
fn snippets_of_statements_render_without_a_package() {
    let spec = TransformSpec {
        preset: Some("go"),
        snippet: true,
        ..TransformSpec::default()
    };
    let statements = "user, err := repo.Find(id)\nif err != nil {\n\treturn nil, err\n}\nreturn user.Name, nil";
    let rendered = run_transform(statements, "snippet.go", &spec)
        .unwrap()
        .rendered
        .unwrap();
    assert_eq!(rendered.text(), "user = repo.Find(id)\nreturn user.Name");
    assert_eq!(rendered.lines[0].source_line, 1);
    assert_eq!(rendered.lines[1].source_line, 5);

    let method = "func (s *Store) Count() int {\n\treturn len(s.items)\n}";
    let text = run_transform(method, "snippet.go", &spec)
        .unwrap()
        .rendered
        .unwrap()
        .text();
    assert!(
        text.contains("func Count(self) -> int:\n        return len(self.items)"),
        "{text}"
    );
}

#[test]
fn unknown_and_broken_code_falls_back_without_failing() {
    let source = "package p\n\nfunc f() {\n\tx := \n\tgoto done\ndone:\n\tselect {}\n}\n";
    let text = text(source, "python");
    assert!(text.contains("func f():"), "{text}");
    assert!(text.contains("done:"), "{text}");
}

#[test]
fn scripts_can_extend_the_go_preset() {
    let script = r#"
        capisce.definePlugin({
            extends: 'go',
            options: { flavor: 'typescript' },
            handlers: {
                statements: {
                    defer_statement(node, api, fallback) {
                        return capisce.doc.concat('// cleanup: ', fallback());
                    },
                },
            },
        });
    "#;
    let spec = TransformSpec {
        script: Some(script),
        ..TransformSpec::default()
    };
    let source = "package p\n\nfunc f(mu *Mutex) {\n\tmu.Lock()\n\tdefer mu.Unlock()\n}\n";
    let text = run_transform(source, "p.go", &spec).unwrap().rendered.unwrap().text();
    assert!(text.contains("function f(mu: Mutex) {"), "{text}");
    assert!(text.contains("// cleanup: defer mu.Unlock()"), "{text}");
}
