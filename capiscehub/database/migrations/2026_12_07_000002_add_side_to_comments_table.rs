use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    // Which side of a PR diff a comment's line refers to: LEFT is the PR base (a deleted line), RIGHT the head.
    tx.schema()
        .alter("comments", |table| {
            table.string("side").default("RIGHT");
        })
        .await
}
