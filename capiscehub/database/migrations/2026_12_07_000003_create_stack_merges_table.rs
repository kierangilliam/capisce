use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("stack_merges", |table| {
            table.id();
            table.foreign_id("user_id").constrained().cascade_on_delete();
            table.string("owner");
            table.string("name");
            table.big_integer("pull_number");
            table.string("base_branch");
            table.string("merge_method");
            table.boolean("delete_branches").default(false);
            table.string("mode").default("");
            table.string("status");
            table.text("message").nullable();
            table.json("steps").default("[]");
            table.timestamps();

            table.index(["user_id", "owner", "name"]);
        })
        .await
}
