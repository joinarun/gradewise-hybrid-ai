# Accounts and organizer activity

GradeWise uses admin-provisioned Firebase Authentication accounts. Each account has its own Firebase UID and private workspace. A short judge username such as `reviewer-example` maps to `reviewer-example@judges.gradewise.example` for sign-in. The app also accepts full email addresses.

## Configure Identity Platform

1. Upgrade the Firebase project to **Firebase Authentication with Identity Platform**. Add the hosting domains to **Authentication → Settings → Authorized domains**.
2. Enable **Email/Password** and disable **Email link**, **Google**, and other unused providers. Set `signIn.email.enabled`, `signIn.email.passwordRequired`, `client.permissions.disabledUserSignup`, and `client.permissions.disabledUserDeletion` to `true`. Use `projects.updateConfig` with a field mask for the settings being changed. [Identity Platform config reference](https://cloud.google.com/identity-platform/docs/reference/rest/v2/Config) · [Update project configuration](https://cloud.google.com/identity-platform/docs/reference/rest/v2/projects/updateConfig)
3. Enable the reCAPTCHA Enterprise API. Provision the `identitytoolkit.googleapis.com` service identity and grant it `roles/identitytoolkit.serviceAgent` in the Firebase project so that it can create and use the managed sign-in keys. Configure the **Email/Password** integration in `AUDIT` mode, validate that a browser receives the managed configuration and can sign in, then verify `recaptchaConfig.emailPasswordEnforcementState=ENFORCE`. Configure the separate App Check key as described in the [deployment guide](deployment.md#1-provision-the-project-and-services). [Identity Platform reCAPTCHA integration](https://cloud.google.com/identity-platform/docs/recaptcha-enterprise)
4. Deploy the sign-in and create blocking functions from this repository. Account creation is restricted to administrators. The sign-in hook requires a password sign-in and a verified account email in `SCHOOL_ALLOWED_EMAILS`. It issues the workspace claim used by the client and rules. Keep authenticated-users mode and Firebase App Check enforcement enabled. [Authentication blocking functions](https://firebase.google.com/docs/auth/extend-with-blocking-functions)

## Provision individual accounts

Use the Firebase Admin SDK from an authorized administrative environment. Create one account per judge, assign a unique strong password, and record the full account email in the private `SCHOOL_ALLOWED_EMAILS` roster. For an event-issued alias, the administrator can set `emailVerified: true` when provisioning it. For a real email address, confirm ownership under your organization’s verification process before setting that flag. Deploy the functions with the updated roster before sending access details. [Firebase Admin user management](https://firebase.google.com/docs/auth/admin/manage-users)

For example, run the following from the repository root after setting `GRADEWISE_PROJECT_ID` as described in the [deployment guide](deployment.md#2-set-up-cloud-functions-runtime-identities). Use Bash for this example. Enter a full email such as `reviewer-example@judges.gradewise.example` and the password when prompted.

```bash
gcloud auth application-default login
npm ci --prefix functions

(
  cd functions || exit 1
  read -r -p "Full account email: " GRADEWISE_ACCOUNT_EMAIL
  read -rs -p "New account password: " GRADEWISE_ACCOUNT_PASSWORD
  printf '\n'
  export GRADEWISE_ACCOUNT_EMAIL GRADEWISE_ACCOUNT_PASSWORD
  GOOGLE_CLOUD_QUOTA_PROJECT="$GRADEWISE_PROJECT_ID" node --input-type=module <<'NODE'
import { applicationDefault, initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'

const { GRADEWISE_PROJECT_ID: projectId, GRADEWISE_ACCOUNT_EMAIL: email,
  GRADEWISE_ACCOUNT_PASSWORD: password } = process.env
if (!projectId || !email || !password) throw new Error('Project, account email, and password are required')
initializeApp({ projectId, credential: applicationDefault() })
await getAuth().createUser({ email, password, emailVerified: true })
NODE
)
```

Share the site link and assigned credentials through a private channel approved by your organization. Keep passwords out of GitHub files, issues, pull requests, and Actions logs. The judge can enter their assigned short username or full email alias. Event aliases use the reserved `.example` domain, so administrators handle password resets.

### Migrate an existing teacher

Look up the existing Firebase user by its current email and use the Admin SDK to set a password on that same UID. Confirm that the account is enabled, verified, and present in the private roster. Test sign-in using the full email address before releasing access. Setting the password on the existing UID preserves the owner-scoped Firestore records and Storage files. [Firebase Admin user management](https://firebase.google.com/docs/auth/admin/manage-users#update_a_user)

In the administrative example above, replace the final `createUser` call with these lines when migrating a verified teacher’s account.

```js
const auth = getAuth()
const existing = await auth.getUserByEmail(email)
await auth.updateUser(existing.uid, { password })
```

### Assign organizer access

Set the `workspaceOrganizer: true` custom claim through the Admin SDK on an explicitly authorized organizer account. Preserve existing custom claims. For example, in the same initialized Admin SDK context, look up the organizer by UID and set the claim.

```js
const auth = getAuth()
const organizer = await auth.getUser(organizerUid)
await auth.setCustomUserClaims(organizer.uid, {
  ...organizer.customClaims,
  workspaceOrganizer: true,
})
```

The organizer signs out and signs in again to refresh the token, then opens **Activity** or `/#/activity` on the school site. Regular accounts can access their own workspaces. The activity callable requires the organizer claim, password sign-in, and App Check. [Firebase custom claims](https://firebase.google.com/docs/auth/admin/custom-claims)

### Update or remove access

Update the private roster and redeploy Functions when approved emails change. When removing a user, disable the account and revoke its refresh tokens. For organizer-only access removal, remove only the `workspaceOrganizer` claim, revoke refresh tokens, and have the user sign in again if they still need workspace access. [Firebase session management](https://firebase.google.com/docs/auth/admin/manage-sessions)

## Enable activity counts

1. Link the **Cloud Logging** integration in the Firebase console and select the Hosting site serving GradeWise. Use Cloud Monitoring in the same project and give the dedicated `WORKSPACE_MONITORING_SERVICE_ACCOUNT` runtime identity `roles/monitoring.viewer`. The [deployment guide](deployment.md#2-set-up-cloud-functions-runtime-identities) shows how to create the identity and grant the role. [Firebase Hosting request logs](https://firebase.google.com/docs/hosting/web-request-logs-and-metrics) · [Cloud Logging and Monitoring IAM](https://cloud.google.com/logging/docs/access-control)
2. Create both project-level counter metrics under **Cloud Logging → Logs-based Metrics** or run the commands below. Where one project exports multiple Hosting sites, scope the page filter to the intended hostname with `jsonPayload.hostname`. [Cloud Logging counter metrics](https://cloud.google.com/logging/docs/logs-based-metrics/counter-metrics)

```sh
gcloud logging metrics create gradewise_page_requests \
  --project "$GRADEWISE_PROJECT_ID" \
  --description "GradeWise Hosting page requests" \
  --log-filter='resource.type="firebase_domain" AND log_id("firebasehosting.googleapis.com/webrequests") AND httpRequest.requestMethod="GET" AND httpRequest.status>=200 AND httpRequest.status<400 AND httpRequest.requestUrl =~ "^https://[^/?#]+(/(index[.]html)?)?([?][^#]*)?$"'

gcloud logging metrics create gradewise_approved_signins \
  --project "$GRADEWISE_PROJECT_ID" \
  --description "GradeWise approved password sign-ins" \
  --log-filter='resource.type="cloud_run_revision" AND jsonPayload.event="gradewise_password_sign_in"'
```

3. Open the hosting site and complete a password sign-in, then verify **Activity** as the organizer. Both metrics start accumulating after creation, and Hosting request logs can take time to arrive. The dashboard shows Hosting requests to `/` and `/index.html` and sign-ins approved by the Firebase hook. Reloads and repeated sign-ins can count again. The 24-hour view groups counts hourly and the 7-day view groups them daily. [Log-based metrics overview](https://cloud.google.com/logging/docs/logs-based-metrics)
