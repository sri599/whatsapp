# Flutter implementation: Admin/staff app

This is the shared Flutter application for `admin` and `staff` accounts. The
backend role returned by login and `/api/auth/me` controls which screens and
actions are enabled. The API remains authoritative. See [API.md](./API.md) for
request/response contracts, [FEATURES.md](./FEATURES.md) for the full feature
matrix, and [FLUTTER_INTEGRATION.md](./FLUTTER_INTEGRATION.md) for shared
HTTP, secure-storage, Firebase, pagination, and media examples.

## 1. Setup and sign-in

Install the shared client dependencies:

```shell
flutter pub add http flutter_secure_storage firebase_core firebase_messaging
flutter pub add flutter_local_notifications
```

`flutter_local_notifications` is optional if foreground push is handled with
an in-app banner. Configure Firebase client files with `flutterfire
configure`; never include the Firebase Admin service-account JSON in Flutter.
The backend's Meta secrets also belong only on the backend.

Choose the API base URL from the build flavor (Android emulator:
`http://10.0.2.2:3000`; iOS simulator: `http://localhost:3000`; production:
HTTPS API origin).

Login flow:

1. `POST /api/auth/login` with email/password.
2. Store `data.token` with `flutter_secure_storage`; keep user summary in
   memory.
3. This app accepts only roles `admin` and `staff`. If login returns
   `superadmin`, do not show this app's inbox; direct the operator to the
   superadmin app.
4. On restore, call `GET /api/auth/me`. On `401`, delete the token and return
   to login. Tokens last seven days and have no refresh endpoint.
5. On logout, unregister this device if practical, call
   `POST /api/auth/logout`, then clear local auth state.

If a staff member's `adminId` is null, show an account-not-assigned message
and ask a superadmin to assign the staff member to an active admin. Do not
silently treat that staff account as an admin or as a member of another team.

## 2. Role-based screens

| Screen/operation | Admin | Staff |
|---|---|---|
| Inbox and contacts | Own admin team | Assigned admin team |
| Phone display | Visible | Visible only if `canViewCustomerPhone` is true |
| WhatsApp settings | Read/write/deactivate own team settings | Read-only public config status |
| Create accounts | Create staff only, attached to self | No |
| Manage account | Own staff (name, password, active state, phone visibility) | No |
| Assign/reassign staff | No | No |
| Export CSV | Own team or a selected staff member | No |
| Saved contacts | Own address book | Own address book |
| FCM devices | Own devices | Own devices |

Use the authenticated user's role to build the menus. Continue to handle
`403` because the server may reject a stale or unauthorized UI action.

## 3. Admin screens

### Team staff list and account management

Call `GET /api/admin/users?limit=50`. Admins receive only their own staff.
Append pages with `after=<nextCursor>`; keep the same filters and limit. Do
not send `adminId` (only superadmins may filter by it).

Create staff:

```json
{
  "name": "Support Agent",
  "email": "staff@example.com",
  "password": "a-strong-password"
}
```

`role` is optional and defaults to `staff`; if sent it must be `staff`.
The backend automatically sets `adminId` to the signed-in admin. Passwords
must be at least 10 characters and email must be valid-looking. Duplicate
email returns `409`.

Admins may update their own staff with
`PATCH /api/admin/users/<staff-id>`:

```json
{ "name": "Support Agent 2", "isActive": true }
```

Supported admin-editable fields: `name`, `password`, `isActive`, and
`canViewCustomerPhone`. An admin cannot change roles, `adminId`, or another
admin's accounts. Password changes/deactivation invalidate that staff
member's sessions. There is no delete account endpoint.

Phone visibility control:

```dart
await api.setStaffPhoneVisibility(staff.id, false);
```

Use the staff row's current `canViewCustomerPhone` value to render the
setting. Refresh the row after success. Phone visibility false hides both
`phoneNumber` and `whatsappUserId` in the staff's contact and conversation
responses, and suppresses phone searching. It does not hide names/profile
names or prevent admin access.

### Team WhatsApp settings

Admins call `GET /api/settings/whatsapp` with no `userId` to read their own
team's public configuration, then `PUT /api/settings/whatsapp` to create or
edit it. The form's non-secret fields are:

```text
appId, businessAccountId, phoneNumberId, graphApiVersion
```

New configs also require `accessToken`, `appSecret`, and `verifyToken`.
`GET` never returns those secret values; it returns
`credentialsConfigured: true|false`. When editing, omit unchanged secret
properties from the request body rather than storing them in Flutter. Send
the current `isActive` value when editing; it defaults to `true` if omitted.
`DELETE /api/settings/whatsapp` deactivates the integration but retains its
stored values. Changing `APP_ENCRYPTION_KEY` on the server makes old encrypted
credentials unreadable.

Staff may call `GET /api/settings/whatsapp` to show the assigned team's public
configuration status. They cannot PUT or DELETE shared settings. Do not show
secret values in either app; the API does not return them.

## 4. Inbox, contacts, and paging

### Contacts

Call `GET /api/contacts?limit=50&search=<optional-text>`. Limit is 1-100;
default is 50. Search matches contact name/profile name and, only when visible
to the current staff member, phone number. Continue with `after=<nextCursor>`.

Contact objects include `_id`, `ownerId`, `name`, `profileName`,
`phoneNumber`, and `whatsappUserId`. For a staff member without phone access,
the last two are `null`; parse them as nullable and never substitute a phone
from cached data or another endpoint.

### Conversations

Call `GET /api/conversations?limit=50&status=open`. Supported statuses are
`open` and `closed`; omit `status` to show both. Results are ordered by recent
activity and include:

- `_id`, `ownerId`, `contactId` (populated contact document), `status`,
  `lastMessageAt`, and timestamps.
- Optional `savedContact: { "_id": "...", "name": "..." }`.

Display fallback: saved contact name, contact name, WhatsApp profile name,
visible phone number, then `"Unknown contact"`. The server already applies
staff phone privacy to the populated contact. Do not show a number when its
field is null.

Use the returned `nextCursor` as `after` for the next page, retaining the
same status filter and page size. On refresh, reload from page one and reset
the cursor; do not append pages fetched under a different filter.

### Messages and conversation status

For a selected conversation call:

```text
GET /api/conversations/<conversationId>/messages?limit=50
```

Messages are chronological within the page. To fetch older messages, send
the response `nextCursor` back as `before`. Limit is 1-100. Add older messages
to the beginning of the list and deduplicate by message `_id`.

Messages may contain null fields and new message types. Important fields:
`direction` (`incoming`/`outgoing`), `messageType`, `messageText`, `mediaId`,
`mediaUrl`, `status`, `whatsappTimestamp`, and `error`. Status may transition
from `sent` to `delivered`, `read`, or `failed`; refresh/poll because there is
no WebSocket/SSE endpoint.

Open/close a conversation with:

```json
{ "status": "closed" }
```

Use `PATCH /api/conversations/:conversationId`; status must be `open` or
`closed`. A later incoming or successfully sent message reopens the same
conversation for that customer and WhatsApp business line.

## 5. Phone privacy and sending

### Staff with phone visibility off

- Show a saved/contact/profile name, not a phone placeholder.
- `phoneNumber` and `whatsappUserId` are null in both contact and conversation
  responses. Saved-contact response numbers are also null.
- Search should not offer phone-number matching.
- Send a single message using `conversationId`; do not send `to`.
- Send bulk messages using `conversationIds` (1-100 IDs), not `recipients`.
- The server resolves the destination number privately and omits it from send
  results.

### Admin or staff with phone visibility on

Send a text message to a number:

```json
{ "to": "15551234567", "text": "Hello" }
```

Or send to a conversation:

```json
{ "conversationId": "<conversation-id>", "text": "Hello" }
```

Bulk sends use a JSON array under `recipients` (1-100 unique phone numbers).
Phone numbers are international digits without punctuation for send APIs.
Admin can also use conversation IDs. Staff with phone visibility on may use
either phone numbers or conversation IDs.

Successful send means Meta accepted the request; it does not mean delivered
or read. Fetch messages again to show webhook-updated status. Bulk sends run
sequentially and may take time. HTTP 207 means partial success; render
`data.sent`, `data.failed`, and each `data.results` item. Do not blindly retry
successful recipients.

### Media messages

Use `http.MultipartRequest` for a file: add `file`, `text` (optional),
`conversationId` or permitted `to`. For bulk, pass `recipients` or
`conversationIds` as a JSON-encoded string field. Let MultipartRequest set
the boundary. Maximum upload is 16 MB; images maximum 5 MB. Alternatively
send JSON with public HTTPS `mediaUrl`, `mediaType`, optional `fileName`, and
optional `text`. Supported types and MIME allowlist are in
[API.md](./API.md#sending-messages).

The backend does not provide inbound media download/proxy. Do not call Meta
directly from Flutter to retrieve inbound media.

## 6. Saved contacts

`GET /api/saved-contacts` returns the signed-in user's own saved contacts,
paginated with `limit`, `after`, and `nextCursor`. Admins cannot browse their
staff's address books. A name match from a teammate's saved contact may still
appear in a shared conversation.

Create:

```json
{ "name": "Alex Rivera", "phoneNumber": "+1 (415) 555-2671" }
```

Names must be 1-100 characters. Numbers are normalized to 7-15 digits and
must start with a non-zero digit. Allowed input formatting includes a leading
`+`, spaces, parentheses, periods, and hyphens; letters/extensions are
rejected. Duplicate normalized numbers for the same owner return `409`.

Use `PATCH /api/saved-contacts/:contactId` with only changed `name` and/or
`phoneNumber`; use DELETE after confirmation. A staff account without phone
visibility sees `phoneNumber: null` in response data. Do not model this field
as required/non-null in Flutter. Staff can create/edit their own entries, but
the API never allows an admin/staff account to target another user's
`userId`.

## 7. CSV export (admin only)

Do not show any export action to staff; the backend also denies it.

An admin may download all of their team:

```text
GET /api/admin/exports?type=all
```

Or select one of their own staff accounts:

```text
GET /api/admin/exports?userId=<staff-id>&type=messages
```

Supported types: `all`, `users`, `contacts`, `saved-contacts`,
`conversations`, `messages`. The response is `text/csv`, not JSON; use a raw
HTTP response and save `bodyBytes`, not the JSON API decoder. `all` combines
datasets using a `recordType` column. Message rows include message text/media
IDs/URLs, not binary files. The export includes phone numbers for authorized
admins even where staff privacy is disabled; protect/share the file
appropriately. WhatsApp records are shared/team-owned, not attributed to
individual staff. Selecting one staff member exports that staff account and
saved contacts plus the shared WhatsApp data for the admin team; it is not a
per-agent activity report.

Example saving the raw response bytes:

```dart
import 'dart:io';
import 'package:path_provider/path_provider.dart';

final response = await api.exportReport(
  type: 'messages',
  userId: selectedStaff.id,
);
final directory = await getTemporaryDirectory();
final file = File('${directory.path}/staff-messages.csv');
await file.writeAsBytes(response.bodyBytes, flush: true);
```

## 8. Push notifications

Each user manages only their own device registrations:

1. Initialize Firebase and request OS notification permission.
2. Register a non-empty FCM token with
   `POST /api/notifications/devices` and `{ token, platform, enabled }`.
3. Store the returned device `_id`; the server never returns the token.
4. Use GET/PATCH/DELETE `/api/notifications/devices` to manage this device.
5. Listen for token refresh and register the replacement before unregistering
   the old device. Unregister before logout when possible.
6. Handle foreground messages, notification taps, and cold-start
   `getInitialMessage()`. Use `data.type` and IDs to navigate, then refetch
   current data.

Event types include incoming message, failed delivery, status change, account
change, WhatsApp setting change, and send result. Push is best-effort and
contains no message body or customer phone number. The Android channel is
`whatsapp_messages`; iOS needs valid APNs configuration. Enabling push returns
`503` if Firebase Admin is not configured server-side.

## 9. Errors and release checklist

| Status | Flutter behavior |
|---|---|
| `400` | Show validation message and preserve form inputs. |
| `401` | Clear secure token, cancel authenticated state, return to login. |
| `403` | Explain role/permission denial; do not retry unchanged request. |
| `404` | Refresh the affected list or show the record was removed. |
| `409` | Show duplicate/conflict or protected-role transition. |
| `207` | Display per-recipient bulk-send outcomes. |
| `502` | Show WhatsApp/all-recipient send failure and offer safe retry. |
| `503` | Explain Firebase server configuration is unavailable when enabling push. |

Before release, verify:

- Admin login cannot access another admin's staff/settings/export.
- Staff sees only the assigned admin's data and cannot access account/export
  actions.
- Both roles append contact, conversation, saved-contact, user, and message
  pages using the correct cursor parameter.
- Phone-hidden staff render nullable phone fields safely and send by
  conversation IDs.
- Admin phone-visibility toggle refreshes the affected staff entry.
- Settings never expect secrets back from GET and do not store them locally.
- CSV download is admin-only and uses raw bytes.
- Push registration handles denial, disabled server FCM, token refresh, and
  logout.
- No Meta or Firebase Admin secret is present in app assets, logs, or
  analytics.
