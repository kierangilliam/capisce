use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("pr_file_reviews", |table| {
            table.id();
            table.foreign_id("repository_id").constrained().cascade_on_delete();
            table.foreign_id("user_id").constrained().cascade_on_delete();
            table.big_integer("pull_number");
            table.string("path");
            table.string("viewed_sha");
            table.timestamps();

            table.unique(["repository_id", "user_id", "pull_number", "path"]);
        })
        .await?;

    tx.schema()
        .create("pr_item_reviews", |table| {
            table.id();
            table.foreign_id("repository_id").constrained().cascade_on_delete();
            table.foreign_id("user_id").constrained().cascade_on_delete();
            table.big_integer("pull_number");
            table.string("path");
            table.string("item_key");
            table.boolean("hidden").default(false);
            table.timestamps();

            table.unique(["repository_id", "user_id", "pull_number", "path", "item_key"]);
        })
        .await?;

    tx.schema()
        .create("branch_reads", |table| {
            table.id();
            table.foreign_id("repository_id").constrained().cascade_on_delete();
            table.foreign_id("user_id").constrained().cascade_on_delete();
            table.string("branch");
            table.string("path");
            table.string("item_key").default("");
            table.string("content_hash");
            table.string("source").default("manual");
            table.timestamp("read_at");
            table.timestamps();

            table.unique(["repository_id", "user_id", "branch", "path", "item_key"]);
            table.index(["repository_id", "user_id", "branch"]);
        })
        .await?;

    tx.schema()
        .create("comments", |table| {
            table.id();
            table.foreign_id("repository_id").constrained().cascade_on_delete();
            table.foreign_id("user_id").constrained().cascade_on_delete();
            table.big_integer("pull_number").nullable();
            table.string("branch");
            table.string("path");
            table.string("item_key").nullable();
            table.big_integer("line");
            table.string("commit_sha");
            table.text("code_snippet").nullable();
            table.big_integer("parent_id").nullable();
            table.string("author_kind").default("user");
            table.text("body");
            table.boolean("carried_to_main").default(false);
            table.timestamp("resolved_at").nullable();
            table.timestamps();

            table.index(["repository_id", "user_id", "resolved_at"]);
            table.index(["repository_id", "user_id", "path"]);
        })
        .await?;

    tx.schema()
        .create("agent_tokens", |table| {
            table.id();
            table.foreign_id("user_id").constrained().cascade_on_delete();
            table.string("name");
            table.string("token_hash").unique();
            table.timestamp("last_used_at").nullable();
            table.timestamps();
        })
        .await
}
