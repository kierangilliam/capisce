use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    // Null until the user picks a flavor during onboarding.
    tx.schema()
        .alter("users", |table| {
            table.string("pseudocode_flavor").nullable();
        })
        .await
}
