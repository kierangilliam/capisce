use laravel::model::{Faker, IntoCreate, create, factory, model};
use laravel::time::Timestamp;

#[model]
pub struct Repository {
    pub id: u64,
    pub owner: String,
    pub name: String,
    #[default]
    pub default_branch: String,
    pub github_installation_id: Option<i64>,
    pub last_synced_sha: Option<String>,
    #[default]
    pub auto_view_removed_files: bool,
    #[default]
    pub auto_view_style_blocks: bool,
    #[default]
    pub viewed_settings_configured: bool,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

impl Repository {
    pub fn full_name(&self) -> String {
        format!("{}/{}", self.owner, self.name)
    }
}

#[factory(Repository)]
pub struct RepositoryFactory;

impl RepositoryFactory {
    fn definition(fake: &mut Faker) -> impl IntoCreate<Repository> {
        create!(Repository {
            owner: fake.user_name(),
            name: fake.slug(),
            default_branch: "main",
        })
    }
}
