## ADDED Requirements

### Requirement: Passkey sign-in

Podway SHALL offer passkey sign-in to existing accounts wherever it knows its own https URL (or localhost
for development): a "Sign in with a passkey" button first on the sign-in page, above GitHub and Google.
A passkey is added in Settings by a signed-in user and is bound to Podway's hostname. GitHub and Google
sign-in stay. A self-host install without an https `BETTER_AUTH_URL` shows no passkey option.

#### Scenario: Add a passkey, then sign in with it
- **WHEN** a signed-in user adds a passkey in Settings, signs out, and chooses "Sign in with a passkey"
- **THEN** they are signed in to their account and the passkey's "Last used" date is set

#### Scenario: No passkey on this device
- **WHEN** a visitor chooses "Sign in with a passkey" and the browser finds none (or they cancel)
- **THEN** the page stays on sign-in and says to use GitHub or Google, then add a passkey in Settings

### Requirement: Manage passkeys in Settings

Settings SHALL list the user's passkeys with their name, the date added and the date last used, and SHALL
let the user add one and remove one. Removing asks first and says that GitHub and Google still work.

#### Scenario: Remove a passkey
- **WHEN** the user confirms "Remove" for a passkey
- **THEN** it disappears from the list and can no longer sign in
