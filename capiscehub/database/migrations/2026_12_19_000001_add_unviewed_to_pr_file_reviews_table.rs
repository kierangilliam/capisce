use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    // Remembers a reviewer un-marking a file, so "viewed by default" globs don't mark it viewed again on reload.
    tx.schema()
        .alter("pr_file_reviews", |table| {
            table.boolean("unviewed").default(false);
        })
        .await
}
