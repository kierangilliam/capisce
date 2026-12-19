use laravel::auth::Auth;
use laravel::auth::social::{self, Provider};
use laravel::model::{create, update};
use laravel::prelude::*;

use crate::http::handlers::{repositories, welcome};
use crate::models::User;
use crate::services::oauth;

#[laravel::query]
pub struct SignInQuery {
    return_to: Option<String>,
}

/// Sends the user to GitHub. `return_to` brings them back to the page they signed in from; only a
/// path on this site is accepted, so the link can't be used to send someone elsewhere.
#[laravel::auth::page(login)]
pub async fn redirect(session: Session, Query(query): Query<SignInQuery>) -> laravel::Result<Redirect> {
    if let Some(path) = query.return_to.filter(|path| is_local_path(path)) {
        session.put("url.intended", path);
    }
    social::provider(Provider::GITHUB)
        .scopes(["read:user", "user:email", "repo"])
        .redirect()
}

pub async fn callback(auth: Auth<User>) -> laravel::Result<Redirect> {
    let profile = social::user(Provider::GITHUB).await?;

    let user = match find_or_create_user(&profile).await? {
        SignIn::User(user) => *user,
        SignIn::NoVerifiedEmail => {
            return Ok(redirect!(welcome::show).with("status", "GitHub did not provide a verified email address."));
        }
        SignIn::EmailTaken => {
            return Ok(redirect!(welcome::show).with(
                "status",
                "Another GitHub account is already signed up with this email address. Sign in with that account.",
            ));
        }
    };

    auth.login(&user).remember(true).await?;

    Ok(Redirect::intended(repositories::index, ()))
}

/// Signing out also disconnects the user's coding agents, so it is the way to cut off one they no longer trust.
pub async fn destroy(auth: Auth<User>) -> laravel::Result<Redirect> {
    if let Some(user) = auth.user().await? {
        oauth::revoke_user_tokens(user.id).await?;
    }
    auth.logout().await?;

    Ok(redirect!(welcome::show))
}

fn is_local_path(path: &str) -> bool {
    path.starts_with('/') && !path.starts_with("//") && !path.contains('\\') && !path.chars().any(char::is_control)
}

enum SignIn {
    User(Box<User>),
    NoVerifiedEmail,
    /// The email belongs to a user who signs in with a different GitHub account. Linking it would
    /// hand that user's comments, settings and agent tokens to whoever controls this account now.
    EmailTaken,
}

async fn find_or_create_user(profile: &social::User) -> laravel::Result<SignIn> {
    let github_login = profile.raw["login"].as_str().map(str::to_string);
    let avatar_url = profile.avatar.clone();

    if let Some(mut existing) = User::first_where(
        User::provider.eq(&profile.provider) & User::provider_id.eq(&profile.id),
    )
    .await?
    {
        let name = profile.name.clone().unwrap_or_else(|| existing.name.clone());
        update!(existing {
            name,
            github_login,
            avatar_url,
            github_token: Some(profile.token.clone()),
        })
        .await?;
        return Ok(SignIn::User(Box::new(existing)));
    }

    let Some(email) = profile.verified_email() else {
        return Ok(SignIn::NoVerifiedEmail);
    };

    if let Some(mut existing) = User::first_where(User::email.eq(email)).await? {
        if existing.provider_id.is_some() {
            return Ok(SignIn::EmailTaken);
        }
        update!(existing {
            provider: Some(profile.provider.clone()),
            provider_id: Some(profile.id.clone()),
            github_login,
            avatar_url,
            github_token: Some(profile.token.clone()),
            email_verified_at: Some(laravel::now()),
        })
        .await?;
        return Ok(SignIn::User(Box::new(existing)));
    }

    let user = create!(User {
        name: profile.name.as_deref().unwrap_or(email),
        email,
        email_verified_at: Some(laravel::now()),
        provider: Some(profile.provider.clone()),
        provider_id: Some(profile.id.clone()),
        github_login,
        avatar_url,
        github_token: Some(profile.token.clone()),
    })
    .await?;

    Ok(SignIn::User(Box::new(user)))
}
