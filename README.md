# Franklin Tutors Clearance

A free system that clears students from Franklin School's Tutors program once they've turned in their missing work.

- **Students** submit proof (name, assignment, links, screenshot) in one short form. Their school email is recorded automatically.
- **Staff** log in to a review portal, check the screenshot, and **approve** or **return it with a reason**.
- **Everyone gets emails**: a receipt when the student submits, and the decision once it's reviewed.
- **Everything is saved** in a Google Sheet, with an activity log.

![Student form](images/student-form.png)
![Staff portal](images/staff-portal.png)

## What's in this repository
| Path | What it is |
|---|---|
| `index.html`, `images/` | The project website (published with GitHub Pages) |
| `apps-script/Code.gs` | Backend: saves submissions, staff logins, emails |
| `apps-script/Submit.html` | Student clearance form |
| `apps-script/Admin.html` | Staff portal: review queue, staff management |
| `SETUP.md` | Step-by-step setup guide |

## How it's built
Google Apps Script web app + Google Sheets + Google Drive. It costs nothing to run and needs no server.
Staff passwords are stored only as salted SHA-256 hashes, and repeated wrong logins lock the username.

## Status
Prototype, ready for a pilot with the Tutors program.

Built by Jiyan Bansal, Franklin School, Jersey City.
