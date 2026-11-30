# Deploy GradeWise Hybrid AI

| Environment | What it provides |
| --- | --- |
| Local sample | Synthetic rubric, paper, and simulated AI. Runs without a Firebase project. |
| Local app with test Firebase | Live authentication, storage, and AI from Vite on localhost. Uses an isolated Firebase test project. |
| Firebase Hosting | School workspace with authenticated access, private storage, actual hybrid grading, and corrected PDFs. |
| GitHub Pages | Public synthetic sample. Available offline after a successful online visit and cache setup. |
| Android and iOS apps | Bundled synthetic sample, offline from first launch, with native PDF export. [Build and install the mobile apps](../mobile/README.md). |

## Run locally

Use Node.js 22.13+ or 24 LTS and npm. From the repository root, install the locked dependencies and start Vite. GitHub Actions builds the public demo with Node.js 24, and Cloud Functions uses its configured Node.js 22 runtime.

```sh
npm ci
npm run dev
```

If Vite has no Firebase configuration, it opens the sample workspace. Open the URL printed in the terminal, select the sample paper, and choose **Evaluate paper**. The sample resets on reload. For a built version at the root URL, run `npm run build` followed by `npm run preview`.

### Verify the local build

Java 21 or later is required for the Firestore emulator. Run `java -version` to check the shell’s active version before running the Security Rules tests. The last command starts temporary local emulators. [Firebase Emulator Suite installation](https://firebase.google.com/docs/emulator-suite/install_and_configure)

```sh
npm test
npm run build
npm ci --prefix functions
npm --prefix functions run check
npm --prefix functions run test:auth
npx --yes firebase-tools@15.37.0 emulators:exec \
  --only firestore,storage --project demo-gradewise \
  "npm --prefix functions run test:rules"
```

### Connect localhost to a test project

1. Follow the Firebase provisioning and deployment steps below for a separate test project. Under Firebase Authentication settings, add `localhost` to **Authorized domains**.
2. Copy [`.env.example`](../.env.example) to `.env.local`. Fill in the test Web app configuration and its reCAPTCHA Enterprise site key. Set `VITE_APP_CHECK_DEBUG=true`.
3. Start Vite and open its `localhost` URL. Open the browser console to get the generated App Check debug token. In the test project’s App Check console, open the registered Web app and choose **Manage debug tokens**. Register the token there and reload. Keep the token private and revoke it when finished. [Firebase App Check debug provider for web](https://firebase.google.com/docs/app-check/web/debug-provider)
4. Sign in with an [admin-provisioned test account](accounts-and-activity.md#provision-individual-accounts). Allow `localhost` in Authentication’s authorized domains for the test project. The App Check debug token applies to App Check. Identity Platform still evaluates the separate reCAPTCHA sign-in check. Use synthetic documents for integration tests. The emulator commands above exercise the rules separately.

## Deploy to Firebase

### 1. Provision the project and services

1. Create a dedicated Firebase project on **Blaze**. Add a **Web app** in project settings and save its configuration. Provision the **default** Cloud Firestore database in Native mode and the **default** Firebase Storage bucket. Start with locked rules. Select locations appropriate for your school. Functions in this repository deploy to `us-central1`. [Firebase locations](https://firebase.google.com/docs/projects/locations)
2. Upgrade to **Firebase Authentication with Identity Platform**. Enable **Email/Password**, require passwords, and disable public sign-up, Google sign-in, and any unused providers. Set the project support email and add the Firebase Hosting hostname and any production custom hostname to Authentication’s **Authorized domains**. Enable Identity Platform’s managed reCAPTCHA Enterprise integration for Email/Password. Follow [account setup](accounts-and-activity.md#configure-identity-platform) for the exact settings and migration steps.
3. In **AI Services → AI Logic**, run the setup and select **Gemini Enterprise Agent Platform**. In AI Logic settings, enforce **authenticated-users mode**. The repository defaults to `gemini-4-hydrogen` for rubric generation and grading at the `global` AI location. Confirm that the model and location meet the school’s needs. [Firebase AI Logic setup](https://firebase.google.com/docs/ai-logic/get-started) · [Authenticated-users mode](https://firebase.google.com/docs/ai-logic/auth-mode) · [Supported models](https://firebase.google.com/docs/ai-logic/models)
4. Create a **score-based reCAPTCHA Enterprise Web key** for **App Check** in Google Cloud with domain verification enabled. Add the exact production hostnames used by teachers. Register the Firebase Web app in App Check using that key. Enforce App Check for **Firebase AI Logic**, **Cloud Firestore**, and **Cloud Storage** before school rollout. The deletion and activity callables enforce App Check in code. Identity Platform manages its own reCAPTCHA keys for sign-in. Review the Web API key’s allowed HTTP referrers and API restrictions, including Firebase AI Logic. [reCAPTCHA Enterprise App Check](https://firebase.google.com/docs/app-check/web/recaptcha-enterprise-provider) · [Firebase AI Logic security checklist](https://firebase.google.com/docs/ai-logic/security-checklist)
5. Set an AI Logic per-user request limit and Cloud Billing budget alerts. Leave AI prompt and response logging disabled. If AI monitoring is enabled, configure the Cloud Logging exclusion `resource.type="firebasevertexai.googleapis.com/Model"` on sinks that would store the content. Review provider retention, database backups, and bucket retention, soft delete, and versioning before receiving real papers. The app applies no automatic record expiry. [AI Logic quotas](https://firebase.google.com/docs/ai-logic/quotas) · [Cloud Billing budgets](https://cloud.google.com/billing/docs/how-to/budgets) · [AI monitoring and logging](https://firebase.google.com/docs/ai-logic/monitoring) · [Cloud Storage soft delete](https://cloud.google.com/storage/docs/soft-delete)

### 2. Set up Cloud Functions runtime identities

Install the Google Cloud CLI and sign in to an account authorized to manage IAM and deploy. Use the actual Firebase project ID and the exact default bucket name from the Storage console.

```sh
gcloud auth login
export GRADEWISE_PROJECT_ID="your-firebase-project-id"
export GRADEWISE_STORAGE_BUCKET="your-default-storage-bucket"

gcloud iam service-accounts create gradewise-auth \
  --project "$GRADEWISE_PROJECT_ID" --display-name="GradeWise sign-in hooks"

gcloud iam service-accounts create gradewise-deletion \
  --project "$GRADEWISE_PROJECT_ID" --display-name="GradeWise workspace deletion"

gcloud iam service-accounts create gradewise-monitoring \
  --project "$GRADEWISE_PROJECT_ID" --display-name="GradeWise activity metrics"

export GRADEWISE_DELETION_SA="gradewise-deletion@${GRADEWISE_PROJECT_ID}.iam.gserviceaccount.com"
export GRADEWISE_MONITORING_SA="gradewise-monitoring@${GRADEWISE_PROJECT_ID}.iam.gserviceaccount.com"

gcloud projects add-iam-policy-binding "$GRADEWISE_PROJECT_ID" \
  --member "serviceAccount:$GRADEWISE_DELETION_SA" --role "roles/datastore.user"

gcloud storage buckets add-iam-policy-binding "gs://$GRADEWISE_STORAGE_BUCKET" \
  --member "serviceAccount:$GRADEWISE_DELETION_SA" --role "roles/storage.objectUser"

gcloud projects add-iam-policy-binding "$GRADEWISE_PROJECT_ID" \
  --member "serviceAccount:$GRADEWISE_MONITORING_SA" --role "roles/monitoring.viewer"
```

These predefined roles cover the deletion function’s Firestore transaction and recursive delete, and object listing and deletion in the records bucket. The example grants Firestore access across the dedicated project and Storage access on the one bucket. If the project contains other databases, limit the Firestore grant to the app’s database with an IAM condition. The sign-in runtime needs no Firestore or Storage roles. [Firestore IAM](https://cloud.google.com/firestore/native/docs/security/iam) · [Firestore database-level IAM](https://cloud.google.com/firestore/native/docs/manage-databases#configure_per-database_access_permissions) · [Cloud Storage IAM roles](https://cloud.google.com/storage/docs/access-control/iam-roles)

The deployment principal needs the Firebase deployment permissions for Hosting, Functions, and Security Rules, plus `iam.serviceAccounts.actAs` on all three runtime accounts. An administrator can grant **Service Account User** directly on those identities. Cloud Functions uses its attached runtime identities without service-account key files. The activity runtime reads aggregate time series through Monitoring Viewer. [Cloud Functions IAM roles](https://cloud.google.com/functions/docs/reference/iam/roles) · [Cloud Logging and Monitoring IAM](https://cloud.google.com/logging/docs/access-control)

### 3. Configure private environment files

From the repository root, create these files once. Edit copies in place for later deployments.

```sh
cp .env.example .env.production.local
cp functions/.env.example "functions/.env.$GRADEWISE_PROJECT_ID"
```

| File | Set these values |
| --- | --- |
| `.env.production.local` | Fill in `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, and `VITE_FIREBASE_APP_ID` from the registered Web app. Set `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` to the score-based key. Keep `VITE_FIREBASE_FUNCTIONS_REGION=us-central1` and `VITE_APP_CHECK_DEBUG=false`. Set the AI location and model IDs if the deployment differs from the defaults. |
| `functions/.env.<project-id>` | Set `SCHOOL_ALLOWED_EMAILS` to the comma-separated roster of provisioned **full email addresses**. Set `TEACHER_AUTH_SERVICE_ACCOUNT` to `gradewise-auth@YOUR_PROJECT.iam.gserviceaccount.com`, `WORKSPACE_DELETION_SERVICE_ACCOUNT` to `gradewise-deletion@YOUR_PROJECT.iam.gserviceaccount.com`, and `WORKSPACE_MONITORING_SERVICE_ACCOUNT` to `gradewise-monitoring@YOUR_PROJECT.iam.gserviceaccount.com`. Replace `YOUR_PROJECT` with the project ID. |

Keep the environment files, account roster, benchmark inputs and approval reports, logs, and student documents in private locations. Share assigned passwords directly through an approved private channel. Keep them out of GitHub files, issues, pull requests, and Actions logs. Vite embeds the Web app configuration in the school site’s client bundle. Firebase Security Rules, App Check, and sign-in control access. Use the [Web environment template](../.env.example) and [Functions environment template](../functions/.env.example). [Firebase Web API keys](https://firebase.google.com/docs/projects/api-keys) · [Functions environment parameters](https://firebase.google.com/docs/functions/config-env)

### 4. Set CORS for authenticated file previews and downloads

Create a temporary `cors.json` outside the repository. Replace the placeholder project ID and include just the origins where you actually serve the app. For a test bucket accessed from Vite, include that test origin with its port.

```json
[
  {
    "origin": ["https://YOUR_PROJECT.web.app"],
    "method": ["GET"],
    "responseHeader": ["Content-Type"],
    "maxAgeSeconds": 3600
  }
]
```

Apply it from the directory containing the temporary file.

```sh
gcloud storage buckets update "gs://$GRADEWISE_STORAGE_BUCKET" --cors-file=cors.json
```

The authenticated browser downloads use the Firebase Storage SDK, so the actual hosting origin must match the bucket’s CORS configuration. [Firebase Storage downloads](https://firebase.google.com/docs/storage/web/download-files) · [Set Cloud Storage CORS](https://cloud.google.com/storage/docs/using-cors)

### 5. Build and deploy

From the repository root, use the explicit project ID for every deployment. Keep `VITE_ENABLE_AUTO_FINALIZE=false` for the initial build. [Firebase CLI deployment](https://firebase.google.com/docs/cli#deploy_a_firebase_project)

```sh
npm ci
npm ci --prefix functions
npm test
npm run build

npx --yes firebase-tools@15.37.0 login
npx --yes firebase-tools@15.37.0 deploy --project "$GRADEWISE_PROJECT_ID" \
  --only firestore:rules,storage,functions,hosting
```

Approve the Firebase CLI prompt for cross-service rules if it appears. GradeWise Storage rules check ownership and record state in Firestore. If an administrator needs to grant it directly, enable the Firebase Rules Firestore Service Agent role for the project’s Cloud Storage for Firebase service agent. [Cross-service Security Rules permissions](https://firebase.google.com/docs/rules/manage-deploy#manage_cross-service_security_rules_permissions)

```sh
GRADEWISE_PROJECT_NUMBER="$(gcloud projects describe "$GRADEWISE_PROJECT_ID" --format='value(projectNumber)')"
gcloud projects add-iam-policy-binding "$GRADEWISE_PROJECT_ID" \
  --member "serviceAccount:service-${GRADEWISE_PROJECT_NUMBER}@gcp-sa-firebasestorage.iam.gserviceaccount.com" \
  --role "roles/firebaserules.firestoreServiceAgent"
```

### 6. Verify the school site

Use synthetic files, two [provisioned test accounts](accounts-and-activity.md#provision-individual-accounts), and an organizer account for these checks. Enable [activity logging](accounts-and-activity.md#enable-activity-counts) before generating test traffic.

| Check | Expected result |
| --- | --- |
| Access | The provisioned accounts can sign in with their assigned passwords. Unlisted accounts and public sign-up are denied. The second account cannot read the first account’s records or files. |
| Organizer activity | **Activity** shows aggregate counts to an organizer. A regular account cannot use the page or retrieve data from its callable. |
| Rubric | PDF or Word upload generates an editable rubric. The teacher can edit and approve it. |
| Hybrid grading | On supported desktop Chrome, prepare the device model and evaluate a prose answer. Inspect **AI usage** for device results where the app accepts them. Evaluate a visual answer to exercise cloud routing. |
| Cloud-only grading | In a browser without the Chrome Prompt API, a new paper can still be evaluated through cloud AI. |
| Downloads and review | Open the source PDF from Storage, resolve any flagged items, approve final marks, and open the corrected PDF. |
| Deletion | Delete a synthetic submission and exam. Verify the active records and objects are removed according to the configured retention policy. |

See [account lifecycle](accounts-and-activity.md#update-or-remove-access) for roster updates and revoking access.

## Qualify automatic finalization

Use an adjudicated benchmark of at least **3 papers and 30 answers**, with each answer independently scored by **two teachers**. Use de-identified papers and adjudicate disagreements to establish the reference marks.

1. Evaluate fresh submissions of the same papers and approved rubrics in two environments. Use compatible Chrome with the local model ready for the hybrid run, and a browser without the Chrome Prompt API for the cloud-only run.
2. Gather automatic marks before teacher changes, the two teachers’ scores, the adjudicated scores, and the cloud layout and grading attempt counts for both runs. Record unresolved automatic marks as `null`. Run `npm run benchmark -- --help` for the schema and counting rules.
3. Create the private approval report, then build with automatic finalization enabled.

```sh
mkdir -p benchmark
npm run benchmark -- /secure/path/calibration.json --approval benchmark/approval.json
VITE_ENABLE_AUTO_FINALIZE=true npm run build
```

The benchmark requires automatic totals for at least 90% of readable papers, at least 95% of automatic totals within 3 percentage points of the adjudicated total, a hybrid mean absolute error at most 0.5 percentage points above cloud-only, and at least 30% fewer cloud requests. The build checks the passing report and matches its model IDs against the configured rubric and grading model IDs. Use `GRADEWISE_BENCHMARK_APPROVAL` to point to a report outside the default location. Repeat the benchmark after changing models or grading behavior.

If the school explicitly waives the benchmark for a particular deployment, use both `VITE_ENABLE_AUTO_FINALIZE=true` and `GRADEWISE_WAIVE_AUTO_FINALIZE_BENCHMARK=true` for that build. Omit the waiver for future builds that require qualification. A paper with unresolved pages, marks, or choice rules still goes to teacher review.

Once the enabled build is ready, release it with the same Firebase CLI and `--only hosting`. To restore teacher approval for future evaluations, rebuild with automatic finalization disabled and redeploy Hosting.

## Publish the public GitHub Pages demo

The workflow builds a sample-only site for the repository’s `/gradewise-hybrid-ai/` path. It uses synthetic files and simulated AI and needs no Firebase credentials or GitHub Actions secrets.

1. Locally, run the following and open `http://localhost:4173/gradewise-hybrid-ai/`.

   ```sh
   npm ci
   npm run build:pages
   npm run preview:pages
   ```

2. In the GitHub repository, choose **Settings → Pages → Build and deployment → Source → GitHub Actions**. Push to `main`, or run **Deploy GitHub Pages** from the Actions tab. [GitHub Pages publishing source](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
3. Open the [published demo](https://joinarun.github.io/gradewise-hybrid-ai/) online and wait for **Offline ready**. Disconnect, reload the same URL in the same browser profile, and verify sample evaluation and corrected PDF download. Clearing browser site data removes the cached copy. Use the Firebase deployment for school sign-in, real uploads, and live AI.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| A school build opens the synthetic workspace | Confirm that all five Firebase Web app settings and the reCAPTCHA site key were present during `npm run build`, then redeploy the new `dist`. |
| Password sign-in fails | Check Email/Password provider settings, Identity Platform reCAPTCHA, the authorized domain, and both deployed blocking functions. Confirm the Firebase user is enabled and marked verified and the full email is in the roster. |
| Activity shows no counts or an unavailable series | Confirm Hosting request logging is linked, the counters use the expected IDs and filters, and the activity runtime has Monitoring Viewer. Newly enabled Hosting logs and Monitoring data can arrive with a delay. [Activity setup](accounts-and-activity.md#enable-activity-counts) |
| The school app receives 401 or 403 from AI Logic | Check teacher sign-in, App Check registration and enforcement, the key’s API restrictions, and AI Logic setup for the selected provider. |
| Files upload but previews or downloads fail | Check the bucket name, the origin and port in CORS, each service’s App Check enforcement, and the Storage service agent’s cross-service Firestore role. |
| Cloud model is unavailable or throttled | Check that the configured model is supported in the configured AI location, the project is on Blaze, the service APIs are enabled, and quotas permit the request. |
| Chrome does not offer a ready device model | Use a compatible desktop Chrome environment, check the Prompt API hardware and download requirements, and retry **Prepare model**. The app routes eligible work to cloud while the local model is unavailable. [Firebase hybrid requirements](https://firebase.google.com/docs/ai-logic/hybrid/web/get-started) |
| CLI reports missing quota project for user Application Default Credentials | If using ADC, set the quota project with `gcloud auth application-default set-quota-project "$GRADEWISE_PROJECT_ID"`. The identity needs `serviceusage.services.use` on that project. [Set the quota project](https://cloud.google.com/docs/quotas/set-quota-project) |
| A completed paper still asks for approval | Check whether the deployed build enabled automatic finalization. For unresolved matches, choice rules, marks, or pages, follow the [teacher guide](teacher-guide.md#resolve-a-flagged-paper). |
