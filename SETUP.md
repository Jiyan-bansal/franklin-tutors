# Franklin Tutors Clearance: Setup Guide

This guide has three parts:
- **Part A:** the app itself (Google Apps Script)
- **Part B:** staff logins
- **Part C:** the project website (GitHub Pages)

```
Student fills the form ──► row in the Google Sheet (Pending review) ──► receipt email
                                   │
                Staff member logs in to the portal and opens it
                                   │
              ┌────────────────────┴────────────────────┐
       Approve and clear                        Return + reason
       Status: Cleared                          Status: Returned
       student emailed                          student emailed the reason, resubmits
```

---

## Part A: The app (about 15 minutes, use your PERSONAL Google account for testing)

1. Go to **sheets.new** and name the sheet `Tutors Clearance (Test)`.
2. Open **Extensions → Apps Script**.
3. Add the three files. Names must be exact:
   - `Code.gs`: replace everything in it with this project's `Code.gs`.
   - **+ → HTML**, name it `Submit`, and paste `Submit.html`.
   - **+ → HTML**, name it `Admin`, and paste `Admin.html`.
   - Save each one (Cmd/Ctrl + S).
4. In the function dropdown next to **Debug**, choose **`setup`**, then click **Run**. If Google asks for permission, click Advanced → Go to project → Allow.
   Your sheet gets the tabs **Submissions**, **Admin Accounts** and **Log**.
5. (Optional) Run **`seedDemoData`** to add sample submissions.
6. Go to **Deploy → New deployment → ⚙️ → Web app**. Set Execute as **Me** and access **Only myself** for testing. Click Deploy and copy the link.

> **Every time you change code:** Deploy → Manage deployments → ✏️ → Version: *New version* → Deploy.

### Test the emails
- Choose **`sendTestEmail`** in the dropdown and click **Run**. You'll get a sample "Cleared" email, the same one students get. Check Spam too.
- For a full test, submit the form yourself and approve it in the portal. The message at the bottom of the portal says who was emailed.
- Emails to **@example.com** addresses (the sample data) are skipped on purpose. Approving a sample row doesn't send anything, which is why you didn't get an email before.
- Every email that's sent (or fails) is recorded in the **Log** tab.

## Part B: Staff logins

1. Open your link with `?page=admin` at the end.
2. The first time, you'll see **Create the Owner account**. Pick your name, a username and a password. Only the Google account that owns the app can do this step.
3. Log in. Go to **Manage staff → Add a staff member**: enter the name and username, click **Generate** for a temporary password, then **Create login**.
4. A box shows their username and password. Click **Copy** and send it to them privately.
5. From the same page you can **Reset password** or **Turn off** anyone. Staff can change their own password under **Change password**.

How it's protected:
- Passwords are never saved, only a salted, scrambled (hashed) version in the **Admin Accounts** tab.
- Five wrong passwords locks that username for 15 minutes.
- Staff are logged out after 6 hours without activity.
- Only Owners can see the spreadsheet link and manage staff.
- Don't edit the Salt or Password Hash cells by hand. Use **Reset password** instead.

## Part C: The project website (GitHub Pages, free)

This gives you a real, shareable site like `https://YOURNAME.github.io/franklin-tutors-clearance`, with buttons that open the form and the staff login.

1. Create a free account at **github.com**.
2. Click **+ → New repository**. Name it `franklin-tutors-clearance`, choose **Public**, tick **Add a README**, and click **Create**.
3. Click **Add file → Upload files**. Drag in **everything inside the `franklin-tutors-clearance` folder** from the zip:
   `index.html`, the `images` folder, the `apps-script` folder, `SETUP.md` and `README.md`. Click **Commit changes**.
4. Go to **Settings → Pages**. Under "Branch," choose **main** and **/ (root)**, then click **Save**. Wait 1–2 minutes and refresh. Your site link appears at the top.
5. Connect the buttons: open `index.html` in GitHub, click the ✏️ pencil, scroll to the bottom, and paste your links:
   ```
   const APP_URL  = 'https://script.google.com/macros/s/....../exec';
   const REPO_URL = 'https://github.com/YOURNAME/franklin-tutors-clearance';
   ```
   Click **Commit changes**. The site updates in about a minute.

**Optional extras:** a custom address like `franklintutors.org` costs about $12/year (buy it at a domain registrar, then add it under Settings → Pages → Custom domain).

## Moving to the real pilot (after the Tutors lead says yes)
- The lead makes a copy of the sheet (File → Make a copy copies the code too) from **his school account** and runs `setup`.
- In `CONFIG` at the top of `Code.gs`, set `SCHOOL_DOMAIN` to Franklin's email domain.
- Deploy with **Who has access: Anyone within Franklin**.
- He opens `?page=admin`, creates his Owner login, and adds staff. You can be a second Owner if he wants.
- Update `APP_URL` on the website to his new link.

## Numbers to track during the pilot
- Average time to review (shown in the portal)
- How long the lead spends on Tutors each day, before vs. after
- Number of submissions handled, and how many were returned and why
