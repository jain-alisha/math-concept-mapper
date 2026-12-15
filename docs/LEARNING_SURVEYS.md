# Learning check-ins

Students open **My classes → Activities** in their Student Dashboard, then choose **Before activity** or **After activity**. The activity banner in the playground links to the corresponding dashboard activity. Participation is optional and never blocks mapping. Each check-in has three choices and is intended to take about 30 seconds. The after check-in includes one optional sentence, limited to 240 characters.

Both phases use the same statements.

- I can explain the math ideas in this activity.
- I can explain how these math ideas connect.
- I can use these math ideas to solve a problem.

Each is rated from 1 to 4 using **Not yet**, **With lots of help**, **With a little help**, and **On my own**. No choice is preselected. The optional reflection asks for a connection the student can now explain or a remaining question. The form asks students to leave out names and personal information.

## Teacher view

Select an activity in the existing activity filter, then open **Learning check-ins**. The card reports before, after and paired counts, with the full roster size as context. Only the same students with both phases contribute to the before and after means and their differences. Missing baselines are never imputed. Students may complete just the after phase. A before response cannot be submitted after an existing after response.

These are self-reports of understanding and independence. They are not demonstrated mastery, a validated assessment, or causal evidence of Span's effects. Use optional explanations, map quality and classroom assessment alongside ratings. A zero or negative change is retained. No improvement is assumed.

Written reflections are rendered as text and omitted in Anonymous mode and browser printouts. Class aggregates are still visible. Small classes can still be identifiable from context, so an aggregate view should not be described as anonymous data. The sample dashboards use clearly labeled synthetic or page-local demo responses and do not send survey requests to Supabase.

## Deployment

Apply the existing account/checkpoint migrations first, then run `migrations/20261215_learning_surveys.sql` in the project's Supabase SQL Editor before deploying the static changes. The migration creates the response table, read/delete policies and a submission RPC. It extends `expire_span_maps()` so the existing `span-expire-cloud-maps` daily job also deletes responses older than 12 months. Verify that the existing job is enabled as described in the account guide.

The client cannot directly insert or update responses. The RPC checks the signed-in student's class membership, sets their identity, stamps server time, validates scores and serializes concurrent requests per student/activity. A unique key makes retries idempotent. Teachers have read access to responses for their own activities and current members only, with no editing permission. Students can read and delete their own responses. Removing an activity or account cascades its responses. Responses are not included in map share links or AI requests.

If the migration is absent or a request fails, the check-in area shows a retry message while the rest of the dashboard remains usable. A failed submission preserves the answers on screen. Saved answers are available after reload. Repeated phases return the existing response instead of overwriting it. Students can delete a response and submit it again, subject to the before/after ordering rule.

## Verification

Run `npm ci` then `npm test`. The survey tests exercise matching, missing data, score validation, error recovery, safe text rendering, activity switches, projection mode, student form submission and database role isolation. Verify production with a student and teacher account after migration and deployment.
