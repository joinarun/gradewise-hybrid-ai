# Judge guide

## Sign in to the live workspace

1. Open [GradeWise Hybrid AI](https://workspace.example.invalid/).
2. Enter the **Username or email** and **Password** provided privately by the event organizer. If you received a short username, enter it as given.
3. Choose **Sign in**. Work you create is saved to the judge workspace. Judges who use the same login share that workspace. Use synthetic material and give your exam a recognizable test title.
4. Sign out when you finish, especially on a shared computer. If credentials are missing or fail, contact the organizer privately. Keep passwords out of GitHub and screenshots.

Sign-in uses reCAPTCHA in the background. If the browser blocks the security check, allow reCAPTCHA on this site, reload, and try again.

## Walk through an evaluation

Choose **Open sample workspace** on the sign-in page to start with a synthetic exam, an approved rubric, and a practice answer sheet. Open the practice paper and choose **Evaluate paper**. Review the results, open **AI usage** to see the simulated device and cloud split, then choose **Corrected PDF**.

### Try live grading with the sample files

Download the [question paper](judge-samples/biology-questions.pdf), [model answers](judge-samples/biology-model-answers.pdf), and [practice answer sheet](judge-samples/handwritten-sample.pdf). The three files contain synthetic material and are ready to upload.

1. Sign in, choose **New exam**, and upload the question paper and model answers. Name the exam **Biology practice assessment**.
2. Choose **Generate rubric**. Check that the draft has three questions at four marks each. To exercise cloud grading for the third question, set its answer type to **Equation** if needed. Choose **Approve rubric**.
3. Choose **Upload paper** and add the practice answer sheet with a reference such as `DEMO-PRACTICE`. Choose **Evaluate paper** and resolve anything left in the review queue.
4. Open **AI usage** to see the sources of accepted grades and the requests sent to each route. Follow the [teacher guide](teacher-guide.md) for the full workflow.

Use supported desktop Chrome and choose **Settings → Prepare model** to try on-device grading. The initial model download needs an internet connection. GradeWise can use cloud AI when the browser model is still downloading or unavailable. [Firebase hybrid requirements](https://firebase.google.com/docs/ai-logic/hybrid/web/get-started)

The [GitHub Pages demo](https://joinarun.github.io/gradewise-hybrid-ai/) also runs the synthetic sample. Wait for **Offline ready** on the first online visit before using it offline in the same browser.
