use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    // Coding agents register themselves here (OAuth dynamic client registration) before the user signs them in.
    tx.schema()
        .create("oauth_clients", |table| {
            table.id();
            table.string("client_id").unique();
            table.string("name");
            table.json("redirect_uris");
            table.timestamps();
        })
        .await?;

    // Agent tokens are now issued by the OAuth flow: short-lived, refreshable, and tied to the client that asked.
    tx.schema()
        .alter("agent_tokens", |table| {
            table.string("client_id").nullable().index();
            table.string("refresh_token_hash").nullable().unique();
            table.timestamp("expires_at").nullable();
        })
        .await
}
