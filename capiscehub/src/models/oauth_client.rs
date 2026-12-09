use laravel::db::Json;
use laravel::model::model;
use laravel::time::Timestamp;

#[model(table = "oauth_clients")]
pub struct OAuthClient {
    pub id: u64,
    pub client_id: String,
    pub name: String,
    pub redirect_uris: Json<Vec<String>>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

impl OAuthClient {
    pub fn allows_redirect(&self, redirect_uri: &str) -> bool {
        self.redirect_uris.iter().any(|allowed| allowed == redirect_uri)
    }
}
