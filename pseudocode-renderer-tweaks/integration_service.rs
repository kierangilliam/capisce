pub async fn change_headers(
    integration: &Integration,
    changed: Headers,
    user_id: &str,
) -> Result<(), Error> {
    let mut headers = integration.headers.clone();
    headers.extend(changed.clone());
    let with_new_headers = Integration { headers: headers.clone(), ..integration.clone() };
    match sync_integration(&with_new_headers, user_id).await {
        Ok(()) | Err(IntegrationRefused::NotConnected(_)) => {}
        Err(refused) => return Err(refused.into()),
    }

    update!(models::Integration::query().filter(models::Integration::id.eq(&integration.id)) { headers }).await?;
    let header_names: Vec<String> = changed.keys().cloned().collect();
    let distinct_orgs = integrations.iter().map(|it| it.org_id).collect::<HashSet<_>>();
    tracing::info!(
        event = "integration.headers_changed",
        org_id = %integration.org_id,
        integration_id = %integration.id,
        user_id,
        header_names = ?header_names,
        distinct_orgs = distinct_orgs.len(),
    );
    Ok(())
}
