use std::future::Future;

use laravel::auth::social::Token;
use laravel::http::client;
use laravel::model::update;
use laravel::time::SignedDuration;
use serde::Deserialize;

use crate::models::User;
use crate::services::github_cache::{self, CacheScope};
use crate::services::github_client::{self, GitHubApiError, GitHubRepository};

const EXPIRY_LEEWAY_SECS: i64 = 60;

#[derive(Deserialize)]
struct RefreshResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<i64>,
    scope: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

fn github_oauth_base_url() -> String {
    std::env::var("GITHUB_URL")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "https://github.com".to_string())
}

fn github_oauth_credentials() -> Option<(String, String)> {
    let client_id = std::env::var("GITHUB_CLIENT_ID")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())?;
    let client_secret = std::env::var("GITHUB_CLIENT_SECRET")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())?;
    Some((client_id, client_secret))
}

fn is_expiring_soon(token: &Token) -> bool {
    let Some(expires_at) = token.expires_at else {
        return false;
    };
    let threshold = laravel::now()
        .timestamp()
        .checked_add(SignedDuration::from_secs(EXPIRY_LEEWAY_SECS))
        .unwrap_or_else(|_| laravel::now().timestamp());
    expires_at <= threshold
}

async fn refresh_oauth_token(current: &Token) -> Option<Token> {
    let refresh_token = current
        .refresh
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())?;
    let (client_id, client_secret) = github_oauth_credentials()?;
    let url = format!("{}/login/oauth/access_token", github_oauth_base_url());

    let response = match client::post(&url)
        .header("accept", "application/json")
        .header("user-agent", "capiscehub")
        .form([
            ("client_id", client_id.as_str()),
            ("client_secret", client_secret.as_str()),
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
        ])
        .await
    {
        Ok(response) => response,
        Err(error) => {
            tracing::warn!(error = %error, "GitHub OAuth token refresh request failed");
            return None;
        }
    };

    if !response.successful() {
        tracing::warn!(
            status = response.status().as_u16(),
            "GitHub OAuth token refresh returned non-success status"
        );
        return None;
    }

    let payload: RefreshResponse = match response.json() {
        Ok(parsed) => parsed,
        Err(error) => {
            tracing::warn!(error = %error, "Failed to parse GitHub OAuth token refresh response");
            return None;
        }
    };

    if let Some(err) = payload.error {
        tracing::warn!(
            oauth_error = %err,
            oauth_error_description = payload.error_description.as_deref().unwrap_or(""),
            "GitHub OAuth token refresh rejected"
        );
        return None;
    }

    let access = payload
        .access_token
        .filter(|value| !value.trim().is_empty())?;

    let expires_at = payload.expires_in.and_then(|seconds| {
        laravel::now()
            .timestamp()
            .checked_add(SignedDuration::from_secs(seconds))
            .ok()
    });

    let refresh = payload
        .refresh_token
        .filter(|value| !value.trim().is_empty())
        .or_else(|| current.refresh.clone());

    let scopes = match payload.scope.as_deref() {
        Some(raw) if !raw.trim().is_empty() => raw
            .split([' ', ','])
            .filter(|scope| !scope.is_empty())
            .map(str::to_owned)
            .collect(),
        _ => current.scopes.clone(),
    };

    Some(Token {
        access,
        refresh,
        expires_at,
        scopes,
    })
}

async fn clear_user_token(user: &mut User) {
    if let Err(error) = update!(user { github_token: None }).await {
        tracing::warn!(user_id = user.id, error = %error, "Failed to clear stale GitHub token");
    }
}

/// Attempts to obtain a fresh access token for `user`, guarding against concurrent
/// requests that may have already rotated the refresh token in the database.
async fn try_refresh_user_token(user: &mut User, failed_access: &str) -> Option<String> {
    if let Ok(Some(fresh_user)) = User::find(user.id).await
        && let Some(db_token) = &fresh_user.github_token
        && db_token.access != failed_access
        && !is_expiring_soon(db_token)
    {
        *user = fresh_user;
        return user.github_token.as_ref().map(|t| t.access.clone());
    }

    let current: Token = user.github_token.as_ref()?.clone().into_inner();
    if let Some(new_token) = refresh_oauth_token(&current).await {
        let access = new_token.access.clone();
        if let Err(error) = update!(user { github_token: Some(new_token) }).await {
            tracing::warn!(user_id = user.id, error = %error, "Failed to persist refreshed GitHub token");
        }
        return Some(access);
    }

    // Re-check DB once more in case a concurrent request rotated the refresh token while we waited.
    if let Ok(Some(fresh_user)) = User::find(user.id).await
        && let Some(db_token) = &fresh_user.github_token
        && db_token.access != failed_access
    {
        *user = fresh_user;
        return user.github_token.as_ref().map(|t| t.access.clone());
    }

    None
}

/// Why a session may not read a repository.
#[derive(Debug)]
pub enum RepositoryDenied {
    /// GitHub does not show it to this session, or only the shared public token can see it.
    NotFound,
    /// GitHub could not say whether this session may see it.
    Unavailable(GitHubApiError),
}

impl RepositoryDenied {
    pub fn abort(self) -> laravel::Error {
        match self {
            Self::NotFound => laravel::abort(404),
            Self::Unavailable(err) => err.unavailable(),
        }
    }
}

/// Manages a request's GitHub API credentials, refreshing expiring GitHub App user
/// tokens automatically and falling back cleanly on `401 Unauthorized`.
pub struct GitHubSession {
    user: Option<User>,
    access_token: Option<String>,
    using_user_token: bool,
    reauth_required: bool,
}

impl GitHubSession {
    pub async fn from_user(user: Option<User>) -> Self {
        let Some(mut signed_in) = user else {
            return Self {
                user: None,
                access_token: github_client::public_token(),
                using_user_token: false,
                reauth_required: false,
            };
        };

        let Some(token) = signed_in.github_token.as_ref() else {
            return Self {
                user: Some(signed_in),
                access_token: github_client::public_token(),
                using_user_token: false,
                reauth_required: true,
            };
        };

        if is_expiring_soon(token) && token.refresh.is_some() {
            let current_access = token.access.clone();
            if let Some(fresh_access) =
                try_refresh_user_token(&mut signed_in, &current_access).await
            {
                return Self {
                    user: Some(signed_in),
                    access_token: Some(fresh_access),
                    using_user_token: true,
                    reauth_required: false,
                };
            }

            clear_user_token(&mut signed_in).await;
            return Self {
                user: Some(signed_in),
                access_token: github_client::public_token(),
                using_user_token: false,
                reauth_required: true,
            };
        }

        let access = token.access.clone();
        Self {
            user: Some(signed_in),
            access_token: Some(access),
            using_user_token: true,
            reauth_required: false,
        }
    }

    pub fn user(&self) -> Option<&User> {
        self.user.as_ref()
    }

    pub fn user_id(&self) -> Option<u64> {
        self.user.as_ref().map(|u| u.id)
    }

    pub fn token(&self) -> Option<&str> {
        self.access_token.as_deref()
    }

    pub fn using_user_token(&self) -> bool {
        self.using_user_token
    }

    pub fn github_connected(&self) -> bool {
        self.using_user_token
    }

    pub fn reauth_required(&self) -> bool {
        self.reauth_required
    }

    async fn refresh_after_unauthorized(&mut self) -> bool {
        if !self.using_user_token {
            return false;
        }
        let failed_access = self.access_token.clone().unwrap_or_default();
        if let Some(user) = self.user.as_mut()
            && let Some(fresh_access) = try_refresh_user_token(user, &failed_access).await
        {
            self.access_token = Some(fresh_access);
            self.using_user_token = true;
            self.reauth_required = false;
            return true;
        }
        false
    }

    async fn invalidate_user_token(&mut self) {
        if let Some(user) = self.user.as_mut() {
            clear_user_token(user).await;
        }
        self.using_user_token = false;
        self.reauth_required = self.user.is_some();
        self.access_token = github_client::public_token();
    }

    /// Runs a GitHub read that can fall back to public access when the user's token
    /// is expired or revoked.
    pub async fn call<T, F, Fut>(&mut self, mut op: F) -> Result<T, GitHubApiError>
    where
        F: FnMut(Option<String>) -> Fut,
        Fut: Future<Output = Result<T, GitHubApiError>>,
    {
        match op(self.access_token.clone()).await {
            Err(GitHubApiError::Status(401)) if self.using_user_token => {
                if self.refresh_after_unauthorized().await {
                    match op(self.access_token.clone()).await {
                        Err(GitHubApiError::Status(401)) => {
                            self.invalidate_user_token().await;
                            op(self.access_token.clone()).await
                        }
                        other => other,
                    }
                } else {
                    self.invalidate_user_token().await;
                    op(self.access_token.clone()).await
                }
            }
            other => other,
        }
    }

    /// Opens `owner/name` for this session: its metadata and the cache scope its reads use. A
    /// private repository is readable only with the user's own token, never with the shared public
    /// token, which may see repositories this user cannot. When GitHub can't answer, the answer is no.
    pub async fn repository_access(
        &mut self,
        owner: &str,
        name: &str,
    ) -> Result<(GitHubRepository, CacheScope), RepositoryDenied> {
        let own = self.own_token_user_id().zip(self.access_token.clone());
        let fetched = self
            .call(|token| {
                let own = own.clone();
                async move {
                    let own_token_user = own
                        .filter(|(_, own_token)| token.as_deref() == Some(own_token))
                        .map(|(id, _)| id);
                    github_cache::get_repository(token.as_deref(), own_token_user, owner, name).await
                }
            })
            .await;
        let own_scope = self.own_token_user_id().map(CacheScope::User);
        match fetched {
            Ok(Some(repo)) if !repo.private => Ok((repo, CacheScope::Public)),
            Ok(Some(repo)) => own_scope.map(|scope| (repo, scope)).ok_or(RepositoryDenied::NotFound),
            Ok(None) | Err(GitHubApiError::Status(404)) => Err(RepositoryDenied::NotFound),
            Err(err) => Err(RepositoryDenied::Unavailable(err)),
        }
    }

    /// The signed-in user, when this session reads GitHub with that user's own token.
    pub fn own_token_user_id(&self) -> Option<u64> {
        self.using_user_token.then(|| self.user_id()).flatten()
    }

    /// Runs a cache-scoped GitHub read. When the user's token is invalidated, a public read
    /// falls back to public access; a read in the user's scope does not, because the public
    /// token must never read a private repository on a user's behalf.
    pub async fn call_scoped<T, F, Fut>(
        &mut self,
        scope: &mut CacheScope,
        mut op: F,
    ) -> Result<T, GitHubApiError>
    where
        F: FnMut(CacheScope, Option<String>) -> Fut,
        Fut: Future<Output = Result<T, GitHubApiError>>,
    {
        match op(*scope, self.access_token.clone()).await {
            Err(GitHubApiError::Status(401)) if self.using_user_token => {
                if self.refresh_after_unauthorized().await {
                    match op(*scope, self.access_token.clone()).await {
                        Err(GitHubApiError::Status(401)) => {
                            self.invalidate_user_token().await;
                            self.public_retry(scope, op).await
                        }
                        other => other,
                    }
                } else {
                    self.invalidate_user_token().await;
                    self.public_retry(scope, op).await
                }
            }
            other => other,
        }
    }

    async fn public_retry<T, F, Fut>(&self, scope: &CacheScope, mut op: F) -> Result<T, GitHubApiError>
    where
        F: FnMut(CacheScope, Option<String>) -> Fut,
        Fut: Future<Output = Result<T, GitHubApiError>>,
    {
        match scope {
            CacheScope::Public => op(CacheScope::Public, self.access_token.clone()).await,
            CacheScope::User(_) => Err(GitHubApiError::Status(401)),
        }
    }

    /// Runs a GitHub call that strictly requires a signed-in user's OAuth token.
    pub async fn call_authenticated<T, F, Fut>(&mut self, mut op: F) -> Result<T, GitHubApiError>
    where
        F: FnMut(String) -> Fut,
        Fut: Future<Output = Result<T, GitHubApiError>>,
    {
        if !self.using_user_token {
            return Err(GitHubApiError::Status(401));
        }
        let Some(token) = self.access_token.clone() else {
            return Err(GitHubApiError::Status(401));
        };

        match op(token).await {
            Err(GitHubApiError::Status(401)) => {
                if self.refresh_after_unauthorized().await
                    && let Some(fresh) = self.access_token.clone()
                {
                    match op(fresh).await {
                        Err(GitHubApiError::Status(401)) => {
                            self.invalidate_user_token().await;
                            Err(GitHubApiError::Status(401))
                        }
                        other => other,
                    }
                } else {
                    self.invalidate_user_token().await;
                    Err(GitHubApiError::Status(401))
                }
            }
            other => other,
        }
    }
}
