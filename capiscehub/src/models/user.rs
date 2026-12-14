use laravel::auth::social::{Provider, Token};
use laravel::auth::{Authenticatable, RememberToken};
use laravel::crypt::Encrypted;
use laravel::hash::PasswordHash;
use laravel::model::{Faker, IntoCreate, create, factory, model};
use laravel::time::Timestamp;

#[model]
#[derive(Authenticatable)]
pub struct User {
    pub id: u64,
    pub name: String,
    pub email: String,
    pub email_verified_at: Option<Timestamp>,
    #[serde(skip)]
    pub password: Option<PasswordHash>,
    pub provider: Option<Provider>,
    pub provider_id: Option<String>,
    pub github_login: Option<String>,
    pub avatar_url: Option<String>,
    /// `python`, `typescript` or `php`; None until chosen during onboarding.
    pub pseudocode_flavor: Option<String>,
    /// Where `/` takes this user, such as `/acme/api/pulls`; None for the default home page.
    pub home_path: Option<String>,
    #[serde(skip)]
    pub github_token: Option<Encrypted<Token>>,
    #[serde(skip)]
    pub remember_token: Option<RememberToken>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

#[factory(User)]
pub struct UserFactory;

impl UserFactory {
    fn definition(fake: &mut Faker) -> impl IntoCreate<User> {
        create!(User {
            name: fake.name(),
            email: fake.unique().email(),
            email_verified_at: laravel::now(),
            provider: Some(Provider::GITHUB),
            provider_id: Some(fake.uuid().to_string()),
            github_login: Some(fake.user_name()),
            pseudocode_flavor: Some("python".to_string()),
        })
    }

    /// A user who signed up but has not picked a pseudocode flavor yet.
    pub fn not_onboarded(self) -> Self {
        self.state(|user, _| user.pseudocode_flavor(None::<String>))
    }

    pub fn unverified(self) -> Self {
        self.state(|user, _| user.email_verified_at(None::<Timestamp>))
    }
}
