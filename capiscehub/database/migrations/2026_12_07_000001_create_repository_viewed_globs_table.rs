use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("repository_viewed_globs", |table| {
            table.id();
            table.foreign_id("repository_id").constrained().cascade_on_delete();
            table.string("pattern");
            table.timestamps();

            table.unique(["repository_id", "pattern"]);
        })
        .await
}
