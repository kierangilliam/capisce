// The made-up pull requests behind the landing page's keyboard demo, and the keys it plays by itself.

export type DemoFile = { path: string; added: number; removed: number; auto_viewed?: boolean; diff: string[] };
export type DemoPull = {
    number: number;
    title: string;
    author: string;
    branch: string;
    /** The branch it merges into, when that isn't main. */
    base?: string;
    updated: string;
    body: string;
    files: DemoFile[];
};

export const PULLS: DemoPull[] = [
    {
        number: 216,
        title: 'Show the delivery window at checkout',
        author: 'priya',
        branch: 'checkout-delivery-window',
        updated: '12 minutes ago',
        body: 'Customers kept asking when an order would arrive. Checkout now shows the window the carrier quotes.',
        files: [
            {
                path: 'src/checkout/summary.rs',
                added: 2,
                removed: 0,
                diff: [
                    ' total = cart.subtotal + shipping.price',
                    '+window = carrier.delivery_window(cart.address)',
                    '+summary.add_line("Arrives", window)',
                ],
            },
            {
                path: 'tests/checkout_test.rs',
                added: 2,
                removed: 0,
                auto_viewed: true,
                diff: ['+page = app.get("/checkout")', '+page.assert_see("Arrives")'],
            },
        ],
    },
    {
        number: 214,
        title: 'Let staff refund shipped orders',
        author: 'marco',
        branch: 'staff-refunds',
        updated: '1 hour ago',
        body: 'Support had to ask an engineer for these. Staff can now refund an order after it ships, once.',
        files: [
            {
                path: 'src/orders/refund.rs',
                added: 3,
                removed: 1,
                diff: [
                    ' order = db.orders().find(order_id) or raise OrderError.NotFound',
                    '-if order.shipped_at is not None:',
                    '+if order.shipped_at is not None and not user.is_staff:',
                    '     raise OrderError.Forbidden',
                    '+if order.refunded_at is not None:',
                    '+    raise OrderError.AlreadyRefunded',
                ],
            },
            {
                path: 'src/orders/routes.rs',
                added: 1,
                removed: 1,
                diff: [
                    ' routes.get("/orders/{id}", orders.show)',
                    '-routes.post("/orders/{id}/cancel", orders.refund)',
                    '+routes.post("/orders/{id}/refund", orders.refund)',
                ],
            },
            {
                path: 'tests/refund_test.rs',
                added: 2,
                removed: 0,
                auto_viewed: true,
                diff: ['+response = app.post(f"/orders/{order.id}/refund")', '+response.assert_status(409)'],
            },
            {
                path: 'Cargo.lock',
                added: 1,
                removed: 1,
                auto_viewed: true,
                diff: [' name = "payments"', '-version = "2.3.0"', '+version = "2.4.1"'],
            },
        ],
    },
    {
        number: 215,
        title: 'Add a refund button to the order page',
        author: 'marco',
        branch: 'refund-button',
        base: 'staff-refunds',
        updated: '1 hour ago',
        body: 'Builds on #214. Staff see a Refund button on shipped orders, and it asks before sending money back.',
        files: [
            {
                path: 'web/RefundButton.svelte',
                added: 3,
                removed: 0,
                diff: [
                    '+async function refund():',
                    '+    if not confirm(f"Refund {order.total}?"): return',
                    '+    await post(f"/orders/{order.id}/refund")',
                ],
            },
            {
                path: 'tests/refund_button_test.ts',
                added: 2,
                removed: 0,
                auto_viewed: true,
                diff: ['+page.click("Refund")', '+page.assert_see("Refunded")'],
            },
        ],
    },
    {
        number: 211,
        title: 'Retry failed receipt emails',
        author: 'sam',
        branch: 'receipt-retries',
        updated: 'yesterday',
        body: 'A short outage at the mail provider lost 40 receipts. Sending moves to a job that retries.',
        files: [
            {
                path: 'src/receipts/send.rs',
                added: 1,
                removed: 1,
                diff: [
                    ' receipt = Receipt.for_order(order)',
                    '-mail.send(order.email, receipt)',
                    '+queue.push(SendReceipt(order.email, receipt), tries=5)',
                ],
            },
        ],
    },
];

/** Pull requests that build on each other, bottom first. */
export const STACK = [214, 215];

/** A stop for j/k in the list: one pull request, or a closed stack standing in for its first. */
export type Target = { key: string; pull: DemoPull };

export function list_targets(stack_open: boolean): Target[] {
    return PULLS.flatMap((pull) => {
        if (stack_open || !STACK.includes(pull.number)) return [{ key: `pull-${pull.number}`, pull }];
        return pull.number === STACK[0] ? [{ key: 'stack', pull }] : [];
    });
}

/** What autoplay presses, and when, in milliseconds from the start. */
export type DemoStep = { key: string; label: string; at: number };

export const STEPS: DemoStep[] = [
    { key: 'j', label: 'Move down the list', at: 1000 },
    { key: 'j', label: 'Land on a stack', at: 2300 },
    { key: 'l', label: 'Expand the stack', at: 3900 },
    { key: 'Enter', label: 'Open the first one', at: 5800 },
    { key: 'j', label: 'Go to the first file', at: 7500 },
    { key: 'v', label: 'Mark viewed, move on', at: 9700 },
    { key: 'v', label: 'Mark viewed, move on', at: 11600 },
    { key: ']', label: 'Next in the stack', at: 13200 },
    { key: 'j', label: 'Go to the first file', at: 15000 },
    { key: 'v', label: 'Mark viewed, move on', at: 17000 },
    { key: 'merge', label: 'Open merge stack', at: 18700 },
    { key: 'merge', label: 'Press again to merge both', at: 20700 },
];
export const DURATION = 24000;

/** How many steps have been pressed by `time`. */
export function steps_by(time: number): number {
    return STEPS.filter((step) => step.at <= time).length;
}
