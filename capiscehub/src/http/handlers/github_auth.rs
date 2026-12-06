use laravel::auth::Auth;
use laravel::auth::social::{self, Provider};
use laravel::model::{create, update};
use laravel::prelude::*;

use crate::http::handlers::{repositories, welcome};
use crate::models::User;

#[laravel::auth::page(login)]
pub async fn redirect() -> laravel::Result<Redirect> {
    social::provider(Provider::GITHUB)
        .scopes(["read:user", "user:email", "repo"])
        .redirect()
}

pub async fn callback(auth: Auth<User>) -> laravel::Result<Redirect> {
    let profile = social::user(Provider::GITHUB).await?;

    let Some(user) = find_or_create_user(&profile).await? else {
        return Ok(redirect!(welcome::show).with("status", "GitHub did not provide a verified email address."));
    };

    auth.login(&user).remember(true).await?;

    Ok(Redirect::intended(repositories::index, ()))
}

pub async fn destroy(auth: Auth<User>) -> laravel::Result<Redirect> {
    auth.logout().await?;

    Ok(redirect!(welcome::show))
}

async fn find_or_create_user(profile: &social::User) -> laravel::Result<Option<User>> {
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
        return Ok(Some(existing));
    }

    let Some(email) = profile.verified_email() else {
        return Ok(None);
    };

    if let Some(mut existing) = User::first_where(User::email.eq(email)).await? {
        update!(existing {
            provider: Some(profile.provider.clone()),
            provider_id: Some(profile.id.clone()),
            github_login,
            avatar_url,
            github_token: Some(profile.token.clone()),
            email_verified_at: Some(laravel::now()),
        })
        .await?;
        return Ok(Some(existing));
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

    Ok(Some(user))
}
