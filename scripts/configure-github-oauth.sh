#!/usr/bin/env bash
# Enable "Continue with GitHub" for Quantz Cloud by updating Supabase Auth provider settings.
#
# Before you run this script, create a GitHub OAuth App at https://github.com/settings/applications/new with:
#   Homepage URL:               https://quantz-ide.vercel.app
#   Authorization callback URL: https://<SUPABASE_PROJECT_REF>.supabase.co/auth/v1/callback
#
# Then run:
#   SUPABASE_ACCESS_TOKEN=sbp_... \
#   SUPABASE_PROJECT_REF=your-project-ref \
#   GITHUB_OAUTH_CLIENT_ID=... \
#   GITHUB_OAUTH_CLIENT_SECRET=... \
#   ./scripts/configure-github-oauth.sh
#
# Create a personal access token at https://supabase.com/dashboard/account/tokens.
set -euo pipefail

missing=0
for name in SUPABASE_ACCESS_TOKEN SUPABASE_PROJECT_REF GITHUB_OAUTH_CLIENT_ID GITHUB_OAUTH_CLIENT_SECRET; do
  if [ -z "${!name:-}" ]; then
    echo "Missing: $name" >&2
    missing=1
  fi
done
if [ "$missing" -ne 0 ]; then
  echo "Set the variables above and run this script again." >&2
  exit 1
fi

case "${GITHUB_OAUTH_CLIENT_ID}${GITHUB_OAUTH_CLIENT_SECRET}" in
  *[!A-Za-z0-9._-]*)
    echo "The GitHub client ID or secret contains unexpected characters." >&2
    exit 1
    ;;
esac

payload=$(printf '{"external_github_enabled":true,"external_github_client_id":"%s","external_github_secret":"%s"}' \
  "$GITHUB_OAUTH_CLIENT_ID" "$GITHUB_OAUTH_CLIENT_SECRET")

echo "Updating Supabase Auth settings for project ${SUPABASE_PROJECT_REF}..."
curl --fail-with-body -sS -X PATCH \
  "https://api.supabase.com/v1/projects/${SUPABASE_PROJECT_REF}/config/auth" \
  -H "Authorization: Bearer ${SUPABASE_ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d "$payload" > /dev/null

echo "GitHub provider enabled. The GitHub button turns on after the Auth settings refresh (usually under a minute)."
echo "Callback URL for the GitHub OAuth App: https://${SUPABASE_PROJECT_REF}.supabase.co/auth/v1/callback"
