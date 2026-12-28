# Connect Microsoft 365 and Outlook accounts to Kairos

Kairos reaches Outlook mail, calendars, OneDrive and SharePoint through Microsoft Graph, signed in as you. To do that it
needs an **app registration**: a free entry in Microsoft's Azure portal that names Kairos and says where Microsoft may
send you back after you sign in. You make it once, in your own Microsoft account, and it works for every account you add
afterwards: work, school (for example an `@example.edu` address) and personal (Outlook.com, Hotmail).

It is like the Google OAuth client Kairos asks for in Library: it belongs to you, it costs nothing, and Kairos never
sees your password. There is no client secret.

## 1. Create the registration

1. Open <https://portal.azure.com> and sign in with any Microsoft account. A personal account works; if it has no
   Azure directory yet, the portal makes a free one.
2. Search for **App registrations** and open it. Choose **New registration**.
3. **Name:** `Kairos` (any name; people see it on Microsoft's sign-in page).
4. **Supported account types:** *Accounts in any organizational directory (Any Microsoft Entra ID tenant -
   Multitenant) and personal Microsoft accounts (e.g. Skype, Xbox)*. This lets one registration sign in to a
   university account, a company account and a personal one.
5. **Redirect URI:** choose the platform **Public client/native (mobile & desktop)** and enter
   `http://localhost/api/microsoft/oauth/callback`. Microsoft ignores the port of a `localhost` address for a desktop
   app, so this one entry covers whatever port Kairos runs on.
6. Choose **Register**.

## 2. Two settings on the registration

1. Open **Authentication**. Under **Advanced settings**, set **Allow public client flows** to **Yes** and choose
   **Save**. This allows the "Use a code instead" sign-in, for when the browser cannot come back to this computer.
2. Leave **Certificates & secrets** alone. Kairos is a public client and uses PKCE, not a secret.

## 3. Permissions (optional to pre-add)

Kairos asks Microsoft for each permission only when you turn the matching switch on, so you do not have to add any
here. If you prefer to list them (some organizations require it), open **API permissions**, choose **Add a permission**
> **Microsoft Graph** > **Delegated permissions**, and add only what you will use:

| Switch in Kairos | Delegated permission |
| --- | --- |
| Always | `openid`, `profile`, `offline_access`, `User.Read` |
| Mail: Read | `Mail.Read` |
| Mail: Write (drafts, read/unread, archive, categories) | `Mail.ReadWrite` |
| Mail: Send | `Mail.Send` |
| Calendar: Read | `Calendars.Read` |
| Calendar: Write | `Calendars.ReadWrite` |
| Files: Read (OneDrive and SharePoint) | `Files.Read.All` |
| Files: Write (upload, rename, move, delete, share) | `Files.ReadWrite.All` |

Never add **Application** permissions: Kairos uses delegated ones only, so it can do no more than you can.

## 4. Give Kairos the IDs

1. On the registration's **Overview**, copy the **Application (client) ID** (a GUID such as
   `1a2b3c4d-1111-2222-3333-444455556666`).
2. In Kairos, open **Settings > Connectors** (admin) or **Library > Microsoft 365**, paste it, and leave **Tenant** as
   `common`. Use `organizations` to allow only work and school accounts, `consumers` for personal accounts only, or a
   tenant ID or domain (such as `example.edu`) to allow just one organization.
3. Choose **Save registration**.

## 5. Add your accounts

1. In **Library > Microsoft 365**, type the account's address (optional, it pre-fills Microsoft's page), keep the
   reading boxes you want (mail, calendar, files), and choose **Sign in with Microsoft**. Your browser opens Microsoft's
   page; sign in and accept. Kairos shows the account when Microsoft sends you back.
2. Add the next account the same way (for example your `@example.edu` account, then your `@work.example` account). Each
   one keeps its own sign-in and its own switches.
3. If the browser cannot reach Kairos (another computer, a locked-down browser), choose **Use a code instead**, open
   <https://microsoft.com/devicelogin> anywhere, and type the code Kairos shows.

## Switches, and what asks you

Each account has **Mail: Read, Write, Send**, **Calendar: Read, Write** and **Files: Read, Write**. Turning on a
switch Microsoft has not granted yet opens Microsoft's page for just that permission. Turning one off stops Kairos
using it at once; Microsoft keeps the grant until you remove it at <https://myapps.microsoft.com> (work or school) or
<https://account.live.com/consent/Manage> (personal).

Sending email, deleting files or events, sharing, making links, removing a share and sending invitations ask you,
in chats, scheduled runs and bots alike. A bot at the Full level does these without asking: moving things to the trash,
inviting people, sharing with someone you named, and sending email, except after reading outside content, when it may
only answer in the same conversation. Deleting a meeting you organised that has guests asks you at every level, because
its guests are told it is cancelled. The kill switch and the blocked-recipient list in Settings > General >
Safety cover Microsoft too. A bot or a routine uses Microsoft only when you tick its tools by name in the bot's Access
and name the account.

## "Needs admin approval"

Many universities and companies let only an administrator approve apps. Microsoft then answers with a code such as
`AADSTS65001` or `AADSTS90094`, and Kairos shows **Needs admin approval** with the account's name. Kairos cannot get
past this by itself. Ask the organization's IT help desk to **grant admin consent** for your app registration (give
them the Application (client) ID and the permissions you need from the table above), then choose **Reconnect**. Your
other accounts keep working meanwhile.

## Troubleshooting

- **"Microsoft did not accept the app registration"**: check the Application (client) ID, and that the redirect is
  under **Public client/native (mobile & desktop)**, not **Web**.
- **The code sign-in will not start**: turn on **Allow public client flows** (step 2).
- **Signed in as the wrong account**: Microsoft's page remembers the last account; choose **Use another account** there.
- **Changing the Application (client) ID** forgets every connected Microsoft account: their tokens belonged to the old
  registration. Sign in to each again.
