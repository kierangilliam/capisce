use laravel::auth::Auth;
use laravel::inertia::{self, props};
use laravel::prelude::*;
use serde::Serialize;

use crate::http::handlers::onboarding::flavor_label;
use crate::models::User;
use crate::services::transforms::{self, Flavor, Transform};

/// The same refund handler in three languages, rendered live on the landing page.
const SAMPLES: [(&str, &str, &str); 3] = [
    (
        "Rust",
        "src/orders.rs",
        r#"pub async fn refund<'a>(
    db: &'a Database,
    user: &User,
    order_id: Uuid,
    amount: Option<Money>,
) -> Result<Refund, OrderError> {
    let order = db
        .orders()
        .find(&order_id)
        .await?
        .ok_or(OrderError::NotFound)?;
    if order.shipped_at.is_some() && !user.is_staff {
        return Err(OrderError::Forbidden);
    }
    let amount = amount.unwrap_or_else(|| order.total.clone());
    let refund = payments::refund(&order, &amount).await?;
    for line in order.lines.iter().filter(|line| !line.refunded) {
        db.lines().mark_refunded(&line.id).await?;
    }
    mail::send_refund_notice(&user.email, &refund).await?;
    Ok(refund)
}
"#,
    ),
    (
        "Go",
        "orders/refund.go",
        r#"func (s *Service) Refund(
    ctx context.Context, user *User, id string,
) (*Refund, error) {
    order, err := s.orders.Find(ctx, id)
    if err != nil {
        return nil, fmt.Errorf("find order: %w", err)
    }
    if order.Shipped && !user.IsStaff {
        return nil, ErrForbidden
    }
    refund, err := s.payments.Refund(ctx, order)
    if err != nil {
        return nil, fmt.Errorf("refund payment: %w", err)
    }
    for _, line := range order.Lines {
        if err := s.lines.MarkRefunded(ctx, line.ID); err != nil {
            return nil, err
        }
    }
    if err := s.mail.SendNotice(ctx, user.Email, refund); err != nil {
        return nil, fmt.Errorf("send notice: %w", err)
    }
    return refund, nil
}
"#,
    ),
    (
        "TypeScript",
        "src/orders/refund.ts",
        r#"import type { Request, Response } from 'express';
import { db } from '@/db';
import * as mail from '@/mail';
import * as payments from '@/payments';

export async function refund(
    req: Request<RefundParams>,
    res: Response<Refund>,
): Promise<void> {
    const user = req.user as AuthUser;
    const order = (await db.orders.find(req.params.id))!;
    if (order.shippedAt !== null && !user.isStaff) {
        throw new ForbiddenError();
    }
    const amount = (req.body as RefundInput).amount ?? order.total;
    const refund = await payments.refund(order, amount);
    for (const line of order.lines) {
        await db.lines.markRefunded(line.id);
    }
    await mail.sendRefundNotice(user.email, refund);
    res.json(refund satisfies Refund);
}
"#,
    ),
];

/// A repository's own mapping, run on the landing page to show what it changes.
const CUSTOM_SCRIPT: &str = r#"capisce.definePlugin({
    extends: 'rust',
    handlers: {
        expressions: {
            macro_invocation(node) {
                if (!node.text.startsWith('tracing::')) return;
                return 'log ' + node.text.match(/".*"/)[0];
            },
        },
    },
});
"#;
const CUSTOM_PATH: &str = "src/payments.rs";
const CUSTOM_SOURCE: &str = r#"pub async fn charge(order: &Order) -> Result<Receipt, Error> {
    tracing::info!(order_id = %order.id, "charging order");
    let receipt = gateway::charge(&order.card, order.total).await?;
    Ok(receipt)
}
"#;

#[derive(Serialize)]
struct LanguageSample {
    language: &'static str,
    path: &'static str,
    source: &'static str,
    flavors: Vec<FlavorSample>,
}

#[derive(Serialize)]
struct FlavorSample {
    flavor: Flavor,
    label: &'static str,
    lines: Vec<SampleLine>,
}

#[derive(Serialize)]
struct SampleLine {
    text: String,
    source_line: u32,
}

#[derive(Serialize)]
struct CustomSample {
    script: &'static str,
    before: Vec<SampleLine>,
    after: Vec<SampleLine>,
}

async fn sample_lines(source: &str, path: &str, transform: Transform) -> Vec<SampleLine> {
    let result = transforms::render_cached(source, path, &transform).await;
    let lines = result.rendered.map(|file| file.lines).unwrap_or_default();
    lines
        .into_iter()
        .map(|line| SampleLine {
            text: line.text,
            source_line: line.source_line,
        })
        .collect()
}

async fn language_samples() -> Vec<LanguageSample> {
    let mut samples = Vec::new();
    for (language, path, source) in SAMPLES {
        let mut flavors = Vec::new();
        for flavor in Flavor::ALL {
            let transform = Transform::default_for_path(path).with_flavor(flavor);
            flavors.push(FlavorSample {
                flavor,
                label: flavor_label(flavor),
                lines: sample_lines(source, path, transform).await,
            });
        }
        samples.push(LanguageSample {
            language,
            path,
            source,
            flavors,
        });
    }
    samples
}

async fn custom_sample() -> CustomSample {
    let script = Transform::Script {
        path: ".capisce/transforms/rust.js".to_string(),
        source: CUSTOM_SCRIPT.to_string(),
        options: Default::default(),
    };
    CustomSample {
        script: CUSTOM_SCRIPT,
        before: sample_lines(CUSTOM_SOURCE, CUSTOM_PATH, Transform::default_for_path(CUSTOM_PATH)).await,
        after: sample_lines(CUSTOM_SOURCE, CUSTOM_PATH, script).await,
    }
}

fn default_repository_path() -> Option<String> {
    let raw = std::env::var("DEFAULT_REPOSITORY").ok()?;
    let trimmed = raw.trim().trim_matches('/');
    let mut parts = trimmed.split('/').filter(|part| !part.is_empty());
    let owner = parts.next()?;
    let name = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    Some(format!("/{owner}/{name}"))
}

fn is_self_hosted() -> bool {
    matches!(
        std::env::var("SELF_HOSTED")
            .ok()
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("1" | "true" | "yes")
    )
}

pub async fn show(auth: Auth<User>) -> laravel::Result<Response> {
    if let Some(path) = auth.user().await?.and_then(|user| user.home_path) {
        return Ok(Redirect::to(path).into_response());
    }
    if let Some(path) = default_repository_path() {
        return Ok(Redirect::to(path).into_response());
    }
    if is_self_hosted() {
        return Ok(Redirect::to("/repositories").into_response());
    }

    Ok(inertia::render(
        "Welcome",
        props! {
            samples => language_samples().await,
            custom => custom_sample().await,
        },
    )
    .into_response())
}
