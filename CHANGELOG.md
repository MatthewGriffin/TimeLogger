# Changelog

What's new in each version, written for the people using the app. These notes
appear in the update popup and on the GitHub release, so keep them in plain
language. A version with nothing to notice can say "No visible changes."

## 0.9.6-beta.2

- Sprint Planning: while a sprint runs, Plan next sprint and Finish sprint are now separate. You can plan the next sprint a day or more early without affecting the one running, and unfinished tickets show as Carrying over. Remove one from the next plan to stop it carrying over. The next sprint can have its own points available and support points.
- Sprint Planning: Finish sprint now moves straight on to the next sprint with its planned tickets. If you finish early, it stays on the new sprint even while Jira still shows the old one as running.
- Sprint Planning: the page shows your current and next sprint from your Jira board, and adds the unfinished tickets assigned to you in them. Tickets you remove stay removed. This needs your sprint board set on the page. If you haven't started a sprint here yet, your plan counts as the next sprint.
- Sprint Planning: the search box and its results clear after you add a ticket.
- SBOM Tickets: there's now one Jira filter, with options for product, module, status and priority, and a search box. EPR and EPR Microservices are selected to begin with. Only unfinished tickets are listed. Only the number is kept from a pasted filter link. The first load can take several seconds.
- The Start menu and desktop shortcuts, and Windows' list of installed apps, now say Workbench. The install folder and your saved data haven't changed.

## 0.9.6-beta.1

- New SBOM Tickets page. It lists the open vulnerability tickets for EPR and EPR Microservices, with All, EPR and EPR Microservices views and a Show just mine switch that is on by default. Each ticket shows the reporter, assignee, priority, product, module and status, and opens in Jira.
- SBOM Tickets: each product has its own box for a Jira filter number or link, and clearing it goes back to the default. Keep the whole link if it contains a search of its own (the part after jql=). The list refreshes every five minutes.

## 0.9.5

- TimeLogger is now called Workbench in the app: the window title, sidebar, About page, update messages and notifications. The installer, Start menu entry, data folder and update feed keep the old name for now, so updating and your saved data are not affected.
- New Support Tickets page. It lists the tickets in your Jira support filter with the reporter, assignee, support rank, product, module and current status, with a Show just mine switch that is on by default. Paste a filter number or link to change the filter. The list refreshes every five minutes.
- Wider screens: pages use more of the window, with Sprint Planning, Notes, the Dashboard and pull request and support ticket cards flowing into columns. Submit Time keeps a readable width, and the Dashboard stops widening at about 2200 pixels.
- Sprint Planning: a ticket that is in progress or in the pull request column has an Open PR button when GitHub is connected and a pull request names it. The status text beside Notes on each ticket is gone, since the column already says it.
- Sprint Planning and the Dashboard: the story points expected by now allow for support, so a sprint with a lot of support no longer shows as behind just because of it.
- Jira ticket lookups now share one list that scrolls when it is long. Time tickets are behind a Show time tickets tick box, tickets that are past development are hidden unless you search by key, and Daily Entries leaves out tickets that already have an entry today.
- Daily Scrum: a ticket that appears more than once in a day shows as a single line, with its time added up and each different task name listed.
- Meetings such as the Daily Scrum now get their ticket automatically on Daily Scrum and Submit Time, not only after you open Daily Entries or Calendar.
- Notifications: opening the page clears the number on the sidebar and keeps the notifications listed. The count is also spaced from the Clear all button.
- Notes: a new button on each note asks the AI to look at its category again. Creating and deleting categories, and moving a conflicting entry on Daily Entries, now use proper dialogs in the app.
- Daily Entries: long task names wrap onto two lines. Calendar: event names in the month view are no longer cut off after twelve characters.
- Scroll bars are now slim and dark to match the rest of the app.

## 0.9.5-beta.16

- Daily Scrum: a ticket that appears more than once in a day now shows as a single line, with its time added up and each different task name listed. This applies to yesterday's work and today's meetings.
- Notifications: opening the page now clears the number on the sidebar. The notifications stay listed until you open, complete or clear them.
- Notifications: there's now space between the count and the Clear all button.
- Meetings such as the Daily Scrum now get their ticket automatically when Daily Scrum or Submit Time imports or lists them. Before, Submit Time showed them as having no ticket until you had opened Daily Entries or Calendar.

## 0.9.5-beta.15

- Scroll bars across the app are now slim, rounded and dark to match the rest of it, instead of the default Windows bar. They brighten when you hover over them and turn the accent colour while you drag.

## 0.9.5-beta.14

- Calendar: event names in the month view are no longer cut off after twelve characters. The whole name shows, wrapping onto a second line, and only a longer one is shortened (hover for the full name).

## 0.9.5-beta.13

- Notes: creating and deleting a category now use proper dialogs in the app instead of the browser's pop-up boxes. Deleting a category with notes in it asks, in one dialog, whether to move the notes to another category or delete them too.
- Daily Entries: the question about moving a conflicting entry when you edit one is a dialog too.

## 0.9.5-beta.12

- Notes: each note now has a 🏷️ button that asks the AI to look at its category again without changing the text. A different suggestion appears for you to accept or edit like any other. If the AI would keep the category, it says so, and if the local AI isn't available it says that instead. Notes linked to a ticket don't have the button, since their category is the ticket.

## 0.9.5-beta.11

- Dashboard: the panels now flow into as many columns as fit instead of always two, and the page stops widening at about 2200 pixels, so it no longer stretches on an ultrawide monitor.

## 0.9.5-beta.10

- Daily Entries: a long task name now wraps onto two lines instead of stretching the whole table. If a name needs more than two lines, the task column widens just enough to bring it back to two, and the table scrolls sideways if that is wider than the window.

## 0.9.5-beta.9

- Jira ticket lookups (the search button on Daily Entries, the ticket search on Notes and the meeting ticket prompt) now share one list. It scrolls when it is long, so the window no longer runs off the screen when you search with nothing typed.
- Time tickets are now behind a Show time tickets tick box instead of filling the list.
- Tickets that are past development no longer show in these lookups: Ready for Agile QA, All Dev Done, ready for integration testing, QA Onsite testing, Agile Test Only, Done and the like. Ready for QA Demo is the latest that still shows, and Resolved still shows because that work needs logging. A ticket you search for by its key always shows.
- On Daily Entries, tickets that already have an entry today are left out of the lookup, with a note saying how many.

## 0.9.5-beta.8

- Sprint Planning: the Open PR button now also shows on tickets that are in progress, not only in the pull request column, because some ticket types can't be moved to Ready for PR but still have a pull request.

## 0.9.5-beta.7

- Sprint Planning and the Dashboard: the story points expected by now now allow for support. The sprint's working days are split between support (the points kept for it, or the time it has really taken if that is more) and everything else, and the planned points are spread over what is left. Time already spent on support no longer counts as time that should have gone into the planned points, so a sprint with a lot of support no longer shows as behind just because of it.

## 0.9.5-beta.6

- Notes: the notes now flow into several columns on a wide window instead of each stretching across the whole width.

## 0.9.5-beta.5

- Sprint Planning: the points and settings box, the progress box and the ticket search now sit side by side on a wide window instead of each stretching across the whole width.

## 0.9.5-beta.4

- TimeLogger is now called Workbench in the app: the window title, sidebar, About page, update messages and notifications. The installer, Start menu entry, data folder and update feed keep the old name for now, so updating and your saved data are not affected.
- Submit Time no longer stretches across a wide window; it keeps a readable width in the middle again. The other pages still fill the window.

## 0.9.5-beta.3

- Sprint Planning: a ticket in the pull request column (such as Ready for PR) now has an Open PR button when GitHub is connected and a pull request names the ticket in its title, description or branch. It opens an open pull request if there is one, otherwise the most recent. A ticket with no match shows no button.
- Sprint Planning: removed the status text beside Notes on each ticket, since the column already says it.

## 0.9.5-beta.2

- Pages now use the full width of the window instead of stopping at a fixed width in the middle. On Sprint Planning the board columns, such as Done, now sit side by side as the window gets wider instead of wrapping onto another row. Daily Entries and the Calendar widen the same way, and the pull request cards (on Pull Requests and Daily Scrum) and the Support Tickets cards flow into several columns on a wide window.

## 0.9.5-beta.1

- New Support Tickets page, above Pull Requests. It lists the tickets in your Jira support filter (the 4th line support filter by default), with the reporter, assignee, support rank, product and module, and a coloured label for the ticket's current status, such as Under Investigation, Code Change Required or Waiting for customer. Support tickets get passed between developers, so it shows all of them, with a Show just mine switch that is on by default. Select a ticket to open it in Jira.
- The filter can be changed on the page by pasting a filter number or link, like the board on Sprint Planning. The list refreshes itself every five minutes.

## 0.9.4

- The activity type an entry gets now takes its ticket into account. On a support ticket (its type, project, label or component says support or 4th line), a Defect is sent as Support-Fix and anything else as Support-Investigation. Reviews, meetings and QA keep their own type, and entries on other tickets are decided by their name as before. The same rule counts support time on Sprint Planning and the Dashboard.
- Sprint Planning: the support setting is now story points for the whole sprint rather than per week, so 2 points means two days of support time for the sprint. If you had set the old per-week figure, enter it again.
- When Tempo answers 401 with "problem trying to communicate with Atlassian", the app now says Tempo couldn't reach Atlassian and that your token is probably fine, instead of showing the raw error.

## 0.9.4-beta.2

- The activity type an entry gets now takes its ticket into account. On a support ticket (its type, project, label or component says support or 4th line), a Defect is sent as Support-Fix and anything else as Support-Investigation. Reviews, meetings and QA keep their own type, and entries on other tickets are decided by their name as before. The same rule counts support time on Sprint Planning and the Dashboard.

## 0.9.4-beta.1

- Sprint Planning: the support setting is now story points for the whole sprint rather than per week, so 2 points means two days of support time for the sprint. If you had set the old per-week figure, enter it again.
- When Tempo answers 401 with "problem trying to communicate with Atlassian", the app now says Tempo couldn't reach Atlassian and that your token is probably fine, instead of showing the raw error.

## 0.9.3

- Sprint Planning: removed the Save settings button, since each setting already saves when you leave the field or press Enter. A note under the settings says when they are saved.

## 0.9.3-beta.1

- Sprint Planning: removed the Save settings button, since each setting already saves when you leave the field or press Enter. A note under the settings says when they are saved.

## 0.9.2

- Sprint Planning: fixed the points available and support points not saving, and the Save settings button staying disabled, after you typed a number in them.

## 0.9.2-beta.1

- Sprint Planning: fixed the points available and support points not saving, and the Save settings button staying disabled, after you typed a number in them.

## 0.9.1

- New Sprint Planning page, above Pull Requests. Search Jira for the tickets you plan to take on, add or remove them, and see their story points added up against the points you have available. Start sprint turns it into a progress view using your Jira board's own columns, with tickets and points per column, and it refreshes itself every five minutes. You can keep adding and removing tickets while the sprint runs, and Save settings stores the points available, support points, sprint end date and board.
- While a sprint runs, Sprint Planning and the Dashboard show story points completed against the points expected by now (tickets in the pull request column or after count as completed), and the support time spent against the time kept for support. Support time comes from Tempo entries logged as Support-Fix or Support-Investigation, plus entries not sent yet that would get one of those types. You can set the story points a week kept for support and the date the sprint ends (two weeks after the start if you leave it empty).
- Daily Scrum now shows today's meetings, pulled from your calendar the first time you open it each day, in a Meetings section under Planned for today. Planned for today also includes the tickets assigned to you that are In Progress in Jira.
- Daily Scrum now lists every open pull request you wrote, review or were asked to review, even when its title doesn't name a ticket. Merged and closed ones are listed when they name a ticket you logged time on or that is In Progress in Jira.
- Pull Requests page: it loads 3 at a time and only asks GitHub for the ones on the page, so it is much faster. Merged and closed pull requests are saved after the first load, failed GitHub requests are retried, and the page says when a search is incomplete instead of showing GitHub's error. It also shows who has approved a pull request, and approval alerts that arrive while the app is open now show as a message in the app. The search box is gone; use the filters.
- Submit Time: entries with no ticket can get one by asking the local AI to suggest tickets (nothing is saved until you approve), or by typing it on the row. It has a Today filter, which is the default, and the "all submitted" message and status filters take less room.
- Time tickets now show their PI and type, like "PI 44 TIME-1234 Daily Scrum", in ticket lists, suggestions and notes. Editing an entry suggests tickets in the ticket box, and the search button with an empty task name also lists your time tickets.
- Ticket lookups include tickets you recently updated as well as the ones assigned to you, so a ticket you've passed on to QA can still be logged against.
- Dashboard: Recent Activity no longer lists Lunch. The Settings tab that said "Current Sprint" now says "Current PI".
- Fixed the update installer still failing with "Error opening file for writing" by no longer restarting the background service during an install. You may see the error once more, installing this version.
- Updated the libraries TimeLogger is built on (including the database, Vue and Vuetify). If an update fails to install or the app misbehaves after this one, please let me know.

## 0.9.1-beta.21

- Sprint Planning now has a Save settings button for the points available, support story points, sprint end date and board. It shows when there are unsaved changes and confirms when they are saved.
- Daily Scrum now lists every open pull request you wrote, review or were asked to review, even when its title doesn't name a ticket. Merged and closed ones are still listed when they name a ticket you logged time on yesterday or today, or one that is In Progress in Jira.

## 0.9.1-beta.20

- Sprint story points completed now count tickets from the pull request column onwards (Ready for PR, Ready for QA, Done and so on), because no more development is done on them unless QA sends them back. This applies to the completed against expected figures on Sprint Planning and the Dashboard. The To Do, In Progress and Done counters are unchanged.

## 0.9.1-beta.19

- Submit Time now has a Today filter, and it is the one selected when you open the page.
- Sprint Planning: the counters now follow the Jira board's columns. The first column counts as to do, the last as done and the ones between (such as In Progress and Ready for PR) as in progress, so they match the columns below. Each column also shows its points.
- Sprint Planning now refreshes itself from Jira every five minutes while it is open, without interrupting you if you are typing.
- New sprint settings: the story points a week kept for support (one point is one day's work) and the date the sprint ends. If no end date is set, the sprint ends two weeks after it started.
- While the sprint runs, Sprint Planning shows story points completed against the points expected by now, and the support time spent against the time kept for support. Support time is the time in Tempo logged as Support-Fix or Support-Investigation, plus entries not sent yet that would be given one of those types.
- The Dashboard shows the same two summaries (sprint story points and support time) while a sprint is running.

## 0.9.1-beta.18

- Daily Scrum: Planned for today now includes the tickets assigned to you that are In Progress in Jira, without you having to add them. They come straight from Jira, so they disappear once the ticket moves on, and they have no Remove button.

## 0.9.1-beta.17

- Dashboard: Recent Activity no longer lists Lunch. It's a break rather than an activity, and it was the one item that showed a different tick because it can never be sent to Tempo.

## 0.9.1-beta.16

- The Daily Scrum page now shows today's meetings. The first time you open it each day it pulls them from your calendar automatically, and lists them in a Meetings section under Planned for today, in the same box so everything still fits on screen.

## 0.9.1-beta.15

- Sprint Planning no longer locks once the sprint starts. You can still search for and add tickets, and remove them, while the sprint is running, since tickets do get added mid-sprint.
- While the sprint runs, the progress view now uses your Jira board's own columns (such as Ready for PR and Ready for QA), in the board's order, instead of just To Do, In Progress and Done. Columns that don't fit on one row wrap onto the next. This needs the board number or link set on the page; without it, tickets are grouped by their status instead.
- The sprint counters now show tickets as well as story points (for example "0 pts to do · 7 tickets"), because tickets with no estimate add no points and a points-only counter read as zero.

## 0.9.1-beta.14

- Pull Requests: fixed the long "Some GitHub searches failed" error on later pages. GitHub was being asked to run every search again each time you went to the next page, until it started refusing them. Searches now load in bigger batches, so the following pages reuse them.
- Failed GitHub requests are retried three times before giving up (the retry for server errors and rate limits wasn't working before). If a page is still missing some results, it says "Search incomplete. Press Refresh to try again." instead of showing GitHub's error, and still shows what it found.
- Refresh on the Pull Requests page now reloads only the page you're on and keeps the other pages you've already loaded.

## 0.9.1-beta.13

- Searching for tickets to add on the Sprint Planning page now works like the other ticket lookups: a ticket key anywhere in what you type is found directly, and words are matched in the summary, then anywhere in the ticket, then any one of the words, best match first. It still isn't limited to your own tickets, since next sprint's work is often unassigned.

## 0.9.1-beta.12

- Sprint Planning now finds story points whichever story point field your Jira uses, instead of only two exact names, so estimates on the ticket show up.
- Refresh from Jira re-reads every planned ticket (status, title and points), and it also runs when you open the page, since tickets change during planning. A story point estimate in Jira replaces one you typed in; one you typed in stays only while Jira has none.

## 0.9.1-beta.11

- Sprint Planning: if you paste a full Jira board link, the Open sprint board button now opens exactly that link. Otherwise the link it builds no longer alters your Jira account ID, which could lead to a "can't find what you're looking for" page.

## 0.9.1-beta.10

- Fixed scrolling on the Sprint Planning page: the whole window used to shift up and leave a blank area instead of the page scrolling normally.

## 0.9.1-beta.9

- The Settings tab and its hints that said "Current Sprint" now say "Current PI", since it holds the PI number and PI tickets.

## 0.9.1-beta.8

- Updated the libraries TimeLogger is built on (including the database, Vue and Vuetify). No visible changes, but if an update fails to install or the app misbehaves after this one, please let me know.

## 0.9.1-beta.7

- New Sprint Planning page, above Pull Requests. Search Jira and add the tickets you plan to take on next sprint, remove them again, and see their story points added up against the points you have available. Notes you add to a ticket here also show on the Notes page.
- When you're ready, Start sprint locks the plan and the page becomes a progress view of your tickets (To Do, In Progress, Done) with points done. A button opens your own view of the sprint board in Jira, once you've entered the board number or pasted a board link. Finish sprint takes you back to planning with unfinished tickets carried over.
- Ticket lookups now include tickets you've recently updated as well as the ones assigned to you, so a ticket you've passed on to QA can still be logged against.

## 0.9.1-beta.6

- Fixed approvals and other GitHub review alerts being lost when they arrived while TimeLogger was open and in front. They now show as a short message in the app (and still go to your notifications when the app is in the background).
- The Pull Requests page now shows who has approved a pull request, or asked for changes, and reloads by itself when an alert arrives so it matches.

## 0.9.1-beta.5

- On the Pull Requests page, you can go back while the next page is still loading. The page keeps loading in the background, so it's ready when you come back to it.
- Merged and closed pull requests are now saved on your computer the first time they load and never loaded again, since they don't change. Only the check for new ones is repeated, and Refresh does that. Open pull requests are still reloaded after a minute.

## 0.9.1-beta.4

- The Pull Requests page no longer has a search box. Use the relationship and status filters, which pick what's loaded, and the page keeps what it has loaded for a minute so going back is instant.

## 0.9.1-beta.3

- The Pull Requests page now shows 3 pull requests at a time and only asks GitHub for the ones on the page, so it loads much faster and uses far fewer requests. Going back to a page you've seen is instant.
- Searching the Pull Requests page covers the title, description, comments, repository, author and number. Searching by branch name no longer works.

## 0.9.1-beta.2

- Submit Time takes less room: the "all entries have been submitted" message is now a single line.
- In Local Entries vs Tempo, the status filters are now a dropdown, with a Refresh button on the same row.

## 0.9.1-beta.1

- On the Submit page, entries with no ticket can now get one. Ask the local AI to suggest tickets, then approve or dismiss each one (nothing is saved until you approve), or type a ticket on the row yourself.
- Time tickets now show their PI and type, like "PI 44 TIME-1234 Daily Scrum", in ticket lists and suggestions, under ticket fields, on the entry and note lists, on Daily Scrum, and when choosing a ticket for a meeting.
- Editing an entry now suggests tickets in the ticket box, and the search button with an empty task name also lists your time tickets, not only the tickets assigned to you.
- Fixed the update installer still failing with "Error opening file for writing". The app no longer restarts its background service while an update is installing. You may see the error once more, installing this version.

## 0.9.0

- Daily Scrum now lists the pull requests behind your open blockers, marked as blockers and shown first, and its pull request cards match the Pull Requests page.
- Meetings that match one of your Current Sprint keywords, like the Daily Scrum, now get their ticket automatically. The ones that don't match say why.
- Blockers on a note now show whether they're open or resolved, and you can resolve or reopen one from the note. A resolved blocker no longer comes back after the note is edited.
- The ticket list on Add Entry and notes says what each ticket is, always includes your current PI tickets, and the Jira search button lists your in-progress tickets when the name and ticket are empty.
- The PI Ticket Correction Review now sits below Local Entries vs Tempo on the Submit page, and looks like the rest of that page.
- The pull requests page no longer fails all its searches at once, retries when GitHub has a hiccup, and shows the first error if one still fails.
- You can roll back to an earlier version in Settings > About. The Main update channel is now called Stable, and the app checks for updates every few hours while it's open.
- Updates no longer interrupt you: an "Update available" button appears in the sidebar and shows what's new.
- The update installer no longer fails with "Error opening file for writing". The app now stops its background service before installing. You may see the error once more, installing this version.
- The dashboard workday target now leaves out lunch, so a full day no longer shows an hour remaining.

## 0.9.0-beta.7

- Meetings that match one of your Current Sprint keywords, like the Daily Scrum, now get their ticket automatically. The ones that don't match say why.
- The PI Ticket Correction Review now sits below Local Entries vs Tempo on the Submit page, and looks like the rest of that page.
- The pull requests page no longer fails all its searches at once, retries when GitHub has a hiccup, and shows the first error if one still fails.
- Fixed the update installer failing with "Error opening file for writing" on a native file. The app now stops its background service before installing. You may see the error once more, installing this version.
- The dashboard workday target now leaves out lunch, so a full day no longer shows an hour remaining.

## 0.9.0-beta.5

- The Jira search button on an entry now lists your in-progress tickets to pick from when the name and ticket are empty.
- Made saving the update channel safer, so it can't affect your other settings.

## 0.9.0-beta.4

- The ticket list on Add Entry and notes now says what each ticket is, and always includes your current PI tickets.

## 0.9.0-beta.3

- The notes list now shows whether each blocker is open or resolved.
- You can mark a blocker resolved, or reopen it, from the note itself.
- Fixed a resolved blocker reopening and returning to the Daily Scrum when the note was edited or filed under a category.

## 0.9.0-beta.2

- No visible changes.

## 0.9.0-beta.1

- You can now roll back to an earlier version in Settings > About, if a new one breaks something.
- The Main update channel is now called Stable. Choosing it on a beta build now offers the latest stable release, instead of saying you're up to date.
- The app now checks for updates every few hours while it's open, not only when it starts.
- Fixed a beta install moving to the Stable channel by itself after installing a stable version.

## 0.8.3-beta.2

- Updates no longer interrupt you. An "Update available" button appears in the sidebar instead, and clicking it shows what's new.
- The update popup now lists what changed in each version since yours.

## 0.8.3-beta.1

- No visible changes.

## 0.8.2

- Fixed the Beta update channel, which couldn't find new versions.

## 0.8.1

- No visible changes.

## 0.8.0

- Added a choice of Stable or Beta updates in Settings > About.
