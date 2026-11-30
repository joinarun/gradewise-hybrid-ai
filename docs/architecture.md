# Architecture and AI routing

## Components and data flow

The React app runs the evaluation workflow in the teacher’s browser. Firebase hosts the app, authenticates provisioned accounts, stores private workspaces, and provides the cloud AI endpoint. Cloud Functions check the approved roster at sign-in, delete workspace records on request, and read aggregate activity for organizers.

```mermaid
flowchart LR
  Teacher([Teacher]) -->|Uploads and review| App
  Export -->|Corrected PDF download| Teacher

  subgraph Browser["Teacher’s browser"]
    App["GradeWise React app"]
    PDF["PDF.js<br/>Page and answer images"]
    Rules["Match and grade validation<br/>Totals and feedback"]
    Export["PDF-Lib<br/>Corrected PDF"]
    SDK["Firebase AI Logic SDK"]
    Nano["Chrome Prompt API<br/>Gemini Nano"]
    App --> PDF
    PDF --> SDK
    App -->|Exam sources and rubric| SDK
    SDK -->|Eligible local inference| Nano
    SDK -->|Structured responses| Rules
    Rules -->|Verified results| App
    App --> Export
  end

  subgraph Firebase["School Firebase project"]
    Hosting["Firebase Hosting"]
    Auth["Identity Platform<br/>Password and reCAPTCHA Enterprise"]
    Hooks["Cloud Functions<br/>Verified workspace roster"]
    Store["Cloud Storage<br/>Original files"]
    DB["Cloud Firestore<br/>Rubrics, results, attempts"]
    Delete["Cloud Function<br/>Workspace deletion"]
    Activity["Cloud Function<br/>Organizer activity"]
    Metrics["Cloud Monitoring<br/>Activity counters"]
    Cloud["Firebase AI Logic API<br/>Cloud Gemini on Agent Platform"]
    Auth --> Hooks
    Delete --> Store
    Delete --> DB
    Hosting -->|Page requests| Metrics
    Hooks -->|Approved password sign-ins| Metrics
    Activity -->|Reads counts| Metrics
  end

  Hosting -->|Serves the web app| App
  App -->|Username or email and password| Auth
  App <-->|Private original files| Store
  App <-->|Teacher-scoped records| DB
  App -->|App Check and teacher token| Delete
  App <-->|App Check and organizer token| Activity
  SDK <-->|Auth and App Check| Cloud
```

Firestore and Storage requests use App Check and teacher-specific Security Rules. The deletion function also checks App Check, the teacher’s sign-in claims, and the roster.

Hosting request logs and approved password sign-in events feed Cloud Monitoring counters. The Activity callable returns summed counts to signed-in organizers with the `workspaceOrganizer` claim and a valid App Check token. The dashboard shows aggregate page requests and approved sign-ins over 24 hours and 7 days.

### What the models receive

| Operation | Inputs | Output |
| --- | --- | --- |
| Generate a rubric | Original question paper and model answer documents as PDF, DOC, or DOCX | Draft questions, model answers, mark criteria, and choice rules for the teacher to approve |
| Find answers on a page | A JPEG rendered by PDF.js, approved question identifiers, and relevant labels from the prior page | Answer locations and flags for unclear matches or handwriting |
| Grade an answer | JPEG crops of matched regions, the question, model answer text, and approved criteria. Cloud grading also receives the original model answer file for diagram and equation questions | A transcription, readability flags, criterion marks, evidence quotes with page references, and feedback |

The browser renders the student PDF to images before invoking either model. Masks selected by the teacher are applied during rendering, and excluded pages are skipped. The original PDF remains in the teacher’s private Cloud Storage workspace and is used when creating the corrected PDF. The correction preserves the original pages, so treat the export as a student record.

Handwriting-to-text conversion happens inside the AI grading request. The selected model reads the image and includes a transcription in its grading response. The app checks the evidence against that transcription and saves criterion evidence, marks, and comments. These checks can catch inconsistencies within a response. A model can still misread handwriting consistently, which is one reason to compare grading against teacher-adjudicated papers.

## When on-device and cloud AI are used

```mermaid
flowchart TD
  Exam["Question and model answer documents"] --> Rubric["Cloud Gemini drafts the rubric"]
  Rubric --> Approved["Teacher edits and approves the rubric"]
  Approved --> Page["PDF.js renders each included answer page"]

  Page --> LocalLayout{"Gemini Nano ready<br/>and first pass on page?"}
  LocalLayout -->|Yes| NanoLayout["Gemini Nano locates answers"]
  LocalLayout -->|No or flagged-page retry| CloudLayout["Cloud Gemini locates answers"]
  NanoLayout -->|Error, invalid, or uncertain| CloudLayout
  NanoLayout -->|Layout passes checks| Matches
  CloudLayout -->|Usable answers or clear blank page| Matches["Save verified matches and scan progress"]
  CloudLayout -->|Unresolved locations| Review["Teacher resolves remaining items"]
  Matches -->|For each answer with a match| Crop["PDF.js crops the answer"]
  Matches -->|When no matched answers remain ungraded| Complete

  Crop --> Eligible{"Gemini Nano ready, readable mapped prose,<br/>and within crop and prompt limits?"}
  Eligible -->|Yes| NanoGrade["Gemini Nano transcribes and grades"]
  Eligible -->|No| CloudGrade["Cloud Gemini transcribes and grades"]
  NanoGrade -->|Error, invalid, or uncertain| CloudGrade
  NanoGrade -->|Grade passes checks| Save
  CloudGrade -->|Grade passes checks| Save["Save marks, feedback, and inference source"]
  CloudGrade -->|Grade unresolved| Review

  Save --> Complete{"Required marks, choices,<br/>and pages resolved?"}
  Complete -->|No, after grading| Review
  Review --> Complete
  Complete -->|Yes| Final["Finalize according to deployment settings<br/>Download corrected PDF"]
  Save --> Usage["AI usage<br/>Result source, attempts, cloud tokens"]
```

### Routing checks

- **Model readiness.** The device route requires a ready multimodal Gemini Nano model in a supported desktop Chrome environment. The browser can use cloud inference while the local model is unavailable or still downloading. [Firebase hybrid requirements](https://firebase.google.com/docs/ai-logic/hybrid/web/get-started)
- **Page matching.** GradeWise checks question identifiers, region coordinates, and ambiguous or broken matches. A local error or uncertain layout triggers a cloud scan of the full page image. Valid cloud matches can still be saved when the page has some unresolved regions.
- **Answer grading.** The device route is available for prose answers with an eligible mapping, up to three crops, and up to 5,600 characters across the question, model answer, and criterion descriptions. Equations, diagrams, other answer types, and mappings flagged for extra help go straight to cloud Gemini.
- **Evidence and marks.** Each grade needs clear readability, a nonempty transcript, one result per criterion, marks within the rubric bounds, a page from the submitted crops, and an evidence quote found in the transcript. A device exception, uncertainty flag, or failed check triggers cloud grading. GradeWise uses these structured checks to decide fallback and has no numeric model-confidence cutoff.
- **Finalization.** A complete paper has marks for every counted question, the required number of answers chosen for each choice group, and all pages accounted for. The app can select a choice group automatically when it finds exactly the required number of mapped answers on resolved pages. If automatic finalization is enabled, a complete paper finalizes immediately. Otherwise the teacher approves final marks. For more than one active tab, the app uses a grading lease and checkpoints progress.
- **Usage.** Accepted results are grouped by actual recorded source. The app separately tracks layout and grading attempts, including failures, and displays reported cloud tokens when available. Interrupted requests without a returned result can have an unknown inference source.

Source entry points are [the Firebase client](../src/firebase.ts), [model calls](../src/ai.ts), [grading and routing](../src/grading.ts), [layout validation](../src/layout.ts), [document processing](../src/documents.ts), and [Cloud Functions](../functions/index.js).
