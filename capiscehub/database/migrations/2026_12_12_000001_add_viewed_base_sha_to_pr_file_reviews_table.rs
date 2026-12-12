use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    // The pull request's base when the file was viewed, so "Since viewed" can leave out what the base gained since.
    tx.schema()
        .alter("pr_file_reviews", |table| {
            table.string("viewed_base_sha").nullable();
        })
        .await
}
