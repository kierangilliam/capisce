use laravel::inertia::{self, props};
use laravel::model::update;
use laravel::prelude::*;
use serde::Serialize;

use crate::http::handlers::repositories;
use crate::models::User;
use crate::services::transforms::{self, Flavor, Transform};

/// Where the onboarding middleware sends someone back to once they have picked a flavor.
pub const RETURN_TO: &str = "onboarding.return_to";

/// One function, shown in every flavor so a new user can pick the one they read most easily.
const SAMPLE_PATH: &str = "src/orders.rs";
const SAMPLE: &str = r#"pub async fn refund(user: &User, order_id: u64, amount: Option<u64>) -> Result<Refund, Error> {
    let order = Order::find(order_id).await?.ok_or(Error::NotFound)?;
    if order.shipped && !user.is_staff {
        return Err(Error::Forbidden);
    }
    let lines: Vec<_> = order.lines.iter().filter(|line| !line.refunded).collect();
    let refund = payments::refund(&order, amount.unwrap_or(order.total)).await?;
    for line in lines {
        line.mark_refunded();
    }
    mail::send_refund_notice(&user.email, format!("Refunded {} for order {}", refund.amount, order.id));
    Ok(refund)
}
"#;

#[derive(Serialize)]
struct FlavorSample {
    flavor: Flavor,
    label: &'static str,
    pseudocode: String,
}

#[laravel::input]
#[validate(authenticated)]
pub struct ChooseFlavor {
    #[validate(required)]
    pub flavor: String,
}

pub async fn show(Authenticated(user): Authenticated<User>) -> laravel::Result<Response> {
    let mut samples = Vec::new();
    for flavor in Flavor::ALL {
        let transform = Transform::default_for_path(SAMPLE_PATH).with_flavor(flavor);
        let rendered = transforms::render_cached(SAMPLE, SAMPLE_PATH, &transform).await;
        samples.push(FlavorSample {
            flavor,
            label: flavor_label(flavor),
            pseudocode: rendered.rendered.map(|file| file.text()).unwrap_or_default(),
        });
    }
    Ok(inertia::render(
        "Onboarding",
        props! {
            samples => samples,
            current => user.pseudocode_flavor,
        },
    )
    .into_response())
}

pub async fn store(
    Authenticated(mut user): Authenticated<User>,
    session: Session,
    Valid(input): Valid<ChooseFlavor>,
) -> laravel::Result<Redirect> {
    let flavor = Flavor::from_name(&input.flavor).ok_or_else(|| laravel::abort(422))?;
    update!(user {
        pseudocode_flavor: Some(flavor.name().to_string())
    })
    .await?;
    match session.pull::<String>(RETURN_TO) {
        Some(path) if path.starts_with('/') && !path.starts_with("//") => Ok(Redirect::to(path)),
        _ => Ok(redirect!(repositories::index)),
    }
}

/// Changes the flavor later, from the pull request and file views (JSON, no navigation).
pub async fn update(
    Authenticated(mut user): Authenticated<User>,
    Valid(input): Valid<ChooseFlavor>,
) -> laravel::Result<Json<serde_json::Value>> {
    let flavor = Flavor::from_name(&input.flavor).ok_or_else(|| laravel::abort(422))?;
    update!(user {
        pseudocode_flavor: Some(flavor.name().to_string())
    })
    .await?;
    Ok(Json(serde_json::json!({ "flavor": flavor })))
}

pub fn flavor_label(flavor: Flavor) -> &'static str {
    match flavor {
        Flavor::Python => "Python",
        Flavor::TypeScript => "TypeScript",
        Flavor::Php => "PHP",
    }
}
