# Teacher guide

The [public sample](https://joinarun.github.io/gradewise-hybrid-ai/) is for practice with synthetic files. To grade real papers, use your school’s Firebase-hosted workspace and sign in with the username or email and password provided by your administrator.

## Create and approve an exam

1. Create an exam. Upload the question paper and model answer paper in PDF, DOC, or DOCX format, up to 12 MiB combined.
2. Generate the rubric. Compare the questions, acceptable answers, criteria, point totals, and choice rules with the source documents. Correct anything the model missed, including how many answers count for instructions such as “answer any five.”
3. Save and approve the rubric. The rubric version assigned to a submission is used throughout that evaluation.

## Evaluate a paper

1. Upload a handwritten PDF of up to 30 MiB and 30 pages. Use a school-approved student reference. Before evaluating, mask identifying areas or exclude identifier-only pages. The mask applies to images sent to AI. The original scan and corrected export still contain the original pages.
2. To use local AI, open **Settings → Prepare model** in a compatible desktop Chrome browser and wait for the model to be ready. The first download requires an internet connection. The school workspace also needs an internet connection for sign-in, storing progress, and cloud fallback. [Firebase hybrid requirements](https://firebase.google.com/docs/ai-logic/hybrid/web/get-started)
3. Choose **Evaluate paper**. GradeWise locates answers on the pages, assigns marks against the approved rubric, and saves the results as it goes.

## Resolve a flagged paper

Begin with **Retry flagged pages** if it appears. GradeWise asks cloud Gemini to find answers again on those pages and keeps saved grades. Follow the review queue for any items that still need attention.

| What needs review | What to do |
| --- | --- |
| An answer has no match or its evidence is incomplete | Open the question, go to the page with its answer, and choose **Select answer region**. Draw a box around the response. Choose **Use page** if the answer takes up the full page. Repeat on any page where the answer continues, then choose **Evaluate remaining answers**. |
| A required question was left blank | Open the question and choose **Confirm blank** after checking the scan. |
| A choice group has too many or too few counted answers | In **Questions to count**, select the required number, then choose **Save selection**. For an “any five” map question, choose which five subparts count. |
| AI still cannot assign marks | Open the question and choose **Enter marks manually** to save criterion marks and a comment. |
| A page is still flagged after its answers have been checked | Open that page, verify the matches and any continuations, then choose **Confirm page matches**. |
| A cloud request was interrupted | Choose **Retry interrupted requests** to resume with saved progress. |

A flagged page can still contain answers the app graded successfully. Review the remaining items shown in the queue. If the workspace requires sign-off, choose **Approve final marks** after resolving the queue.

## Check results and export

The paper view shows the total, criterion marks, comments, strengths, and areas for improvement. **AI usage** shows how many results came from the browser, the cloud, or teacher review. It also shows layout and grading attempts and reported cloud tokens when available. Choose **Corrected PDF** once the paper is finalized to download the scan with marks and a feedback summary.
