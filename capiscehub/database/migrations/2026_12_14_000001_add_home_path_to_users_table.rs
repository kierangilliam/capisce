use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    // Null keeps the default home page.
    tx.schema()
        .alter("users", |table| {
            table.string("home_path").nullable();
        })
        .await
}
