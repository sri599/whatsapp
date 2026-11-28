# Product features and role matrix

This describes the backend features available to the Flutter clients. The
repository contains the Node.js API, not Flutter UI code. For exact request and
response shapes see [API.md](./API.md); for app implementation see
[FLUTTER_SUPERADMIN_APP.md](./FLUTTER_SUPERADMIN_APP.md) and
[FLUTTER_ADMIN_STAFF_APP.md](./FLUTTER_ADMIN_STAFF_APP.md).

## Apps and roles

There are two Flutter applications:

1. **Superadmin app:** for accounts whose API `role` is `superadmin`.
2. **Admin/staff app:** one app with separate screens and permissions for
   `admin` and `staff` accounts. The API response role decides which area to
   show.

The backend, not the Flutter app, is the security boundary. Do not rely on
hiding a button as authorization. An endpoint returns `401` for an invalid
session and `403` for an authenticated account without permission.

| Capability | Superadmin | Admin | Staff |
|---|---|---|---|
| View inbox | All teams | Own admin team | Assigned admin's team |
| View customer phone | Yes | Yes | Only if `canViewCustomerPhone` is true |
| Create accounts | Admin or staff | Staff in own team | No |
| Assign/reassign staff to an admin | Any active admin | No | No |
| Set staff phone visibility | Any staff | Own staff | No |
| WhatsApp settings | Any team; global list | Own team | Read-only team status |
| Send WhatsApp messages | Any selected team | Own team | Own team; restricted to conversation IDs when phone is hidden |
| Saved contacts | All users; own records can be global aliases | Own address book | Own address book |
| Export CSV reports | Any admin/team or staff | Own team or own staff | No |
| Manage own FCM device | Yes | Yes | Yes |

## Account hierarchy and sessions

- The bootstrap account from `ADMIN_EMAIL`/`ADMIN_PASSWORD` is the
  `superadmin`; those variables do not reset an existing password.
- A superadmin creates an admin with `POST /api/admin/users` and
  `role: "admin"` (or omits `role`, which defaults to admin for a superadmin).
- An admin creates staff with `POST /api/admin/users`; role defaults to staff,
  and the new staff member is automatically assigned to that admin.
- A superadmin creating staff must provide the target active admin's
  `adminId`. Staff are not assigned directly to superadmins.
- Superadmins can reassign staff by updating their `adminId`. Admins can update
  only their own staff and cannot change roles or assignments.
- User records expose `id`, `name`, `email`, `role`, `adminId`,
  `canViewCustomerPhone`, and `isActive`; password hashes are never returned.
- Accounts can be deactivated, reactivated, renamed, and have passwords reset.
  Password/role changes and deactivation invalidate sessions. There is no
  account-delete endpoint.
- Sessions last seven days. They are opaque bearer tokens, not JWTs, and there
  is no refresh endpoint. Logout, password reset, and deactivation invalidate
  the session.
- At startup, legacy users are converted to staff. Staff linked to a
  non-admin parent are left unmapped and counted in logs; a superadmin must
  assign them to an active admin to restore team access. Staff linked to an
  inactive admin cannot log in until the parent is reactivated or they are
  reassigned.

## Inbox, contacts, and messages

- `GET /api/contacts` lists WhatsApp customer contacts, optionally searches
  names/profile names and visible phone numbers, and uses cursor pagination.
- `GET /api/conversations` lists open/closed conversations, sorted by recent
  activity, populates `contactId`, adds a saved contact match when one exists,
  and uses cursor pagination.
- Admins/staff see their team records. Superadmins see records across teams.
  The current contact/conversation list API has no server-side `userId` or
  `adminId` filter for superadmins; filtering those global results by team in
  Flutter is only complete after all pages are loaded.
- `GET /api/conversations/:conversationId/messages` returns messages in
  chronological order and supports stable cursor pagination via `nextCursor`
  passed back as `before`.
- `PATCH /api/conversations/:conversationId` changes `status` between `open`
  and `closed`. Sending to a closed conversation can create a new open
  conversation.
- WhatsApp Cloud API webhooks create customer contacts/conversations/messages
  and update outgoing message delivery status. Duplicate inbound message IDs
  are ignored.
- Message statuses are `received`, `sent`, `delivered`, `read`, and `failed`.
  Message directions are `incoming` and `outgoing`.
- A webhook can store inbound media IDs, but there is currently no endpoint to
  download/proxy inbound media for a Flutter client. Outgoing media can be
  uploaded or referenced by a public HTTPS URL.
- There is no WebSocket/SSE endpoint. The app should refresh/poll inbox and
  message pages. FCM pushes are best-effort event notifications, not a
  replacement for fetching current data.

## Phone privacy

- Staff's `canViewCustomerPhone` defaults to false. An admin can toggle it per
  staff account; superadmins can toggle it for any staff member.
- When disabled, the API returns `null` for `phoneNumber` and
  `whatsappUserId` in contact/conversation data and saved-contact responses.
  Contact search will not match a phone number.
- Names and WhatsApp profile names remain visible. Flutter should display the
  saved name, contact name, profile name, or a neutral fallback—in that order.
- Staff without phone visibility must send to a conversation ID, not a raw
  phone number. Bulk sends use `conversationIds`. The backend resolves the
  number internally.
- Privacy hides numbers from staff API responses; it does not delete numbers
  from storage or hide them from admins/superadmins and authorized exports.
- Never copy a hidden number from a cached response, push payload, logs, or
  another endpoint into the staff UI.

## Saved contacts

Saved contacts are address-book names and normalized international phone
numbers. They are separate from WhatsApp `Contact` records.

- Admin/staff members manage their own saved-contact entries.
- A superadmin may list all entries, filter by `userId`, and create entries for
  a selected account.
- A superadmin may also save an entry under their own account (omit
  `userId`). That superadmin-level name is preferred across matching chats in
  the global superadmin inbox, so one saved name can label chats from any
  admin team.
- Team members' saved names can label shared team conversations even though
  admins/staff cannot list each other's address books.
- Saved contacts use cursor pagination. Duplicate normalized numbers for the
  same owner return `409`.
- Staff with phone privacy disabled still receive saved names, but
  `phoneNumber` is `null`.

## WhatsApp settings and sends

- Each admin/team owns a WhatsApp Cloud API configuration. Staff read the
  assigned admin's public configuration status; staff cannot change it.
- Superadmins can view all public configurations or select a team using
  `userId`. Admins can read/write/deactivate their own team configuration.
- Access token, App Secret, and webhook verify token are encrypted in MongoDB
  and never returned to Flutter. On update, omit unchanged secret fields.
  Keep `APP_ENCRYPTION_KEY` stable. Meta may revoke/expire access tokens
  separately; that does not automatically erase the stored credential.
- Single sends support a text, uploaded file, public HTTPS media URL, phone
  number, or conversation ID. For staff without phone visibility, use a
  conversation ID.
- Bulk sends support 1-100 unique phone numbers, or 1-100 unique conversation
  IDs for phone-hidden staff. Sends run sequentially. The response includes
  success/failure counts and per-recipient results (`200` all succeed, `207`
  partial, `502` all fail).
- Text is limited to 4096 characters. Uploads are limited to 16 MB; images
  are limited to 5 MB. Supported MIME types and media rules are in
  [API.md](./API.md#sending-messages).
- A successful send means Meta accepted the request, not that it was
  delivered/read. Later webhooks update the stored message status.

## Exports

- `GET /api/admin/exports` streams a CSV for `all`, `users`, `contacts`,
  `saved-contacts`, `conversations`, or `messages`.
- Admins can export their complete team or one of their staff. Superadmins
  select an admin (whole team) or staff member (that staff member's account
  and saved contacts plus their team's shared WhatsApp records).
- Staff cannot export.
- CSV contains one fixed column set and identifies rows by `recordType`.
  `all` combines all datasets in the same CSV.
- Message exports contain message content and media IDs/URLs, not binary media
  files. Password hashes, session tokens, FCM tokens, and Meta secrets are
  excluded. Phone numbers are included for authorized admin/superadmin
  exports; protect the downloaded file as customer data.
- Conversations and messages are owned by the admin team, not individual
  staff. Selecting a staff member therefore exports that member's account and
  saved contacts plus the team's shared WhatsApp records; it cannot represent
  per-staff message attribution.

## Push notifications

- All roles register/manage their own per-device FCM tokens.
- The token is not returned by the API. Enable/disable is per device.
- Server-side `FIREBASE_SERVICE_ACCOUNT_JSON` is required for delivery;
  Flutter must never contain this service-account secret.
- Push types include incoming messages, failed delivery, conversation status
  changes, team account changes, settings changes, and send results.
- Push notification text and data are generic and do not include message
  bodies or customer phone numbers. Use IDs in the data payload to fetch
  current server state.
- Push delivery is best-effort. The API can work without Firebase configured;
  enabling a device returns `503` until the backend is configured.

## Reports and endpoints not provided

- No client-side account signup, password-reset email, or token-refresh flow.
- No export access for staff.
- No assignment of a conversation to an individual staff member; team inbox
  records are shared.
- No realtime socket endpoint or inbound media download/proxy endpoint.
- No payment, CRM, or Meta Graph API calls directly from Flutter.
- No return of Meta credentials to Flutter.
