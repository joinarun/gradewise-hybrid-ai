# GradeWise Hybrid AI

GradeWise helps teachers turn a question paper and model answer into an editable rubric, grade scanned handwritten papers, and produce a corrected PDF with marks, comments, strengths, and areas for improvement.

Firebase AI Logic connects the browser to on-device Gemini Nano and cloud Gemini. GradeWise tries on-device AI for eligible work, uses cloud AI for rubric generation and complex or uncertain answers, and asks the teacher to review anything the automated checks leave unresolved.

## Try the sample

Judges can follow the [judge guide](docs/judge-guide.md) using the workspace URL and sign-in details provided privately by the organizer. The live sign-in page also offers a synthetic sample that anyone with the workspace URL can open. The [GitHub Pages demo](https://joinarun.github.io/gradewise-hybrid-ai/) runs the same sample without an account.

To run the sample locally, use Node.js 22.13+ or 24 LTS.

```sh
npm ci
npm run dev
```

Open the URL Vite prints, select the sample paper, and choose **Evaluate paper**. Open **AI usage** for the breakdown or choose **Corrected PDF** to download the marked paper. The sample uses synthetic documents and simulated AI responses. On GitHub Pages, wait for **Offline ready** during the first online visit to use the sample offline later in the same browser.

## Deployment and project materials

- [Deployment guide](docs/deployment.md) covers local testing, connecting Firebase, deploying a school instance, and publishing the offline demo.
- [Account and activity setup](docs/accounts-and-activity.md) covers admin-provisioned accounts, migration, and the organizer’s activity dashboard.
- [Android and iOS](mobile/README.md) covers building and installing the bundled offline sample apps and exporting a corrected PDF.
- [Architecture and AI routing](docs/architecture.md) shows the components, data flow, and on-device versus cloud decisions.
- [Teacher guide](docs/teacher-guide.md) covers rubrics, evaluation, resolving flags, and exporting results.
- [PowerPoint presentation](docs/GradeWise-Hybrid-AI.pptx) describes the project, teacher workflow, and deployment.

## Verification

```sh
npm test
npm run build
```

See the [deployment guide](docs/deployment.md#verify-the-local-build) for authentication and Firebase Security Rules tests, and [benchmarking](docs/deployment.md#qualify-automatic-finalization) for enabling automatic finalization on real papers.

## License

Copyright 2026 Arun Kumar. Licensed under the [Apache License, Version 2.0](LICENSE).
