use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    // `viewed_settings_configured` separates "never set up" (built-in defaults apply) from "saved with no globs".
    tx.schema()
        .alter("repositories", |table| {
            table.boolean("auto_view_removed_files").default(false);
            table.boolean("viewed_settings_configured").default(false);
        })
        .await
}
