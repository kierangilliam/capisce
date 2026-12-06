use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("repositories", |table| {
            table.id();
            table.string("owner");
            table.string("name");
            table.string("default_branch").default("main");
            table.string("local_path").nullable();
            table.big_integer("github_installation_id").nullable();
            table.string("last_synced_sha").nullable();
            table.timestamps();

            table.unique(["owner", "name"]);
        })
        .await
}
