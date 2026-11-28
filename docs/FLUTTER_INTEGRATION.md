# Flutter integration guide

This guide covers a Flutter client for the WhatsApp Integration API. It describes
the backend contract and client flow; this repository does not contain the
Flutter application itself.

Use [API.md](./API.md) as the complete endpoint reference, including request
fields, response shapes, limits, and error codes. The API base URL is the
deployed HTTPS origin, without a trailing path:
For app-specific screens and permissions see
[FLUTTER_SUPERADMIN_APP.md](./FLUTTER_SUPERADMIN_APP.md) and
[FLUTTER_ADMIN_STAFF_APP.md](./FLUTTER_ADMIN_STAFF_APP.md); the feature matrix
is in [FEATURES.md](./FEATURES.md).

For every backend change that alters a request, response, permission, or
validation rule, update both the API reference and the relevant Flutter
integration steps/client method in this guide. Pure backend implementation
changes that do not alter the client contract do not require a Flutter change.

| Environment | Example base URL |
|---|---|
| Android emulator | `http://10.0.2.2:3000` |
| iOS simulator | `http://localhost:3000` |
| Physical device | `http://<computer-LAN-IP>:3000` |
| Production | `https://<your-api-host>` |

Use HTTPS in production. The Flutter app talks only to this backend; never call
Meta directly or ship Meta access tokens, app secrets, or webhook verify tokens
in the app.

## Install client packages

```shell
flutter pub add http flutter_secure_storage firebase_core firebase_messaging
```

`http` sends requests; `flutter_secure_storage` stores the session token in
platform-secure storage. Keep the token out of source code, logs, analytics,
ordinary preferences, and crash reports.

For foreground tray notifications, also add
`flutter pub add flutter_local_notifications`; an in-app banner can be used
instead. The server requires `FIREBASE_SERVICE_ACCOUNT_JSON` as a deployment
environment secret. That is a private Firebase Admin key and must never be
included in Flutter or committed to the repository.

### Configure the Flutter app with Firebase

1. Use the same Firebase project as the backend's
   `FIREBASE_SERVICE_ACCOUNT_JSON`. Register the Android application ID and
   iOS bundle ID in that project, then run `flutterfire configure` from the
   Flutter project. This generates `firebase_options.dart` and configures the
   platform client files. These Firebase client files are safe for the app;
   they are not the Firebase Admin service-account key.
2. In Firebase Console, configure an APNs authentication key for the iOS app
   under **Project settings → Cloud Messaging**. In the iOS target, enable the
   **Push Notifications** capability. Without APNs configuration, iOS devices
   will not receive remote notifications even if the backend sends them.
3. Initialize Firebase before `runApp` and before accessing
   `FirebaseMessaging.instance`.
4. Request notification permission. iOS and Android 13+ require the user to
   grant permission. Check the returned authorization status and do not send
   `enabled: true` to the backend when permission is denied.
5. On Android, create the notification channel ID `whatsapp_messages` with
   high importance. This is the channel ID used by the backend.
6. Only register a non-empty FCM token. `getToken()` can return `null` until
   Firebase setup, device services, and permissions are ready; show an
   actionable setup/permission state rather than attempting an empty token.

The backend setup is documented in [API.md](./API.md#configure-firebase-on-the-backend).
Set `FIREBASE_SERVICE_ACCOUNT_JSON` in the backend deployment's secret manager,
not in the Flutter project or a committed `.env` file. The service-account
project must match the Firebase project that issued the mobile app's tokens.

Example initialization after running `flutterfire configure`:

```dart
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/widgets.dart';
import 'firebase_options.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Firebase.initializeApp(
    options: DefaultFirebaseOptions.currentPlatform,
  );
  runApp(const MyApp());
}
```

Request permission and decide whether registration should be enabled:

```dart
import 'package:firebase_messaging/firebase_messaging.dart';

Future<bool> requestPushPermission() async {
  final settings = await FirebaseMessaging.instance.requestPermission(
    alert: true,
    badge: true,
    sound: true,
  );
  return settings.authorizationStatus == AuthorizationStatus.authorized ||
      settings.authorizationStatus == AuthorizationStatus.provisional;
}
```

Treat a denied permission as an operating-system setting, not a backend error.
Explain how to enable notifications in system settings instead of repeatedly
prompting. A provisional iOS authorization is allowed by this example; choose
the behavior that matches the app's notification preference UX.

If using `flutter_local_notifications` for foreground display, create the
backend's Android notification channel at app startup:

```dart
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

final flutterLocalNotificationsPlugin = FlutterLocalNotificationsPlugin();

Future<void> createWhatsAppNotificationChannel() async {
  const channel = AndroidNotificationChannel(
    'whatsapp_messages',
    'WhatsApp messages',
    description: 'WhatsApp inbox updates',
    importance: Importance.high,
  );
  await flutterLocalNotificationsPlugin
      .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin>()
      ?.createNotificationChannel(channel);
}
```

## Role-aware app flow

1. **Sign in:** call `POST /api/auth/login` with email/password. Store
   `data.token` securely and use `data.user.role` to choose the initial app
   area. Login roles are `superadmin`, `admin`, and `staff`. After sign-in,
   register this device's FCM token with the push-device API below.
2. **Restore a session:** read the token from secure storage and call
   `GET /api/auth/me`. Use the returned user as the current permission source.
   If the API returns `401`, clear the token and show sign-in. Sessions last
   seven days and there is no refresh-token endpoint.
3. **Load the inbox:** call `GET /api/conversations` and/or
   `GET /api/contacts` with the bearer token. Use the `nextCursor` returned by
   the API to load the next page.
4. **Open a conversation:** use its `_id` to call
   `GET /api/conversations/:conversationId/messages`. Send and close/reopen
   conversations using the same conversation ID.
5. **Sign out:** while the bearer session is still valid, call
   `DELETE /api/notifications/devices/:deviceId` for this device, then call
   `POST /api/auth/logout`; clear the local token after the request completes.

### Screens and permissions by role

| Role | Suggested client flow |
|---|---|
| `superadmin` | Show global account/inbox/settings/export controls. Use `/api/admin/users` to create admins or staff and manage accounts. A superadmin must provide an active admin's `adminId` when creating staff and can pass `userId` to settings and send APIs to select an account/team. |
| `admin` | Show the team's inbox and WhatsApp settings. Create staff with `POST /api/admin/users` (omit `role` or set it to `staff`). For each staff account, update `canViewCustomerPhone` with `PATCH /api/admin/users/:userId`. |
| `staff` | Show the assigned admin's shared inbox. Settings are read-only and resolve to the team's configuration. If `canViewCustomerPhone` is false, display the customer's name/profile rather than a number: `phoneNumber` and `whatsappUserId` are returned as `null`. Send using conversation IDs, not customer numbers. |

Treat these UI rules as presentation only; the backend enforces access. Do not
rely on hiding a button to authorize an API action. An admin can manage only
their own staff. A staff account belongs to one admin/team.

### Admin account and phone-visibility requests

Create an admin (superadmin):

```json
{
  "name": "Team Admin",
  "email": "admin@example.com",
  "password": "a-strong-password",
  "role": "admin"
}
```

Create staff (admin; `role` is optional and defaults to `staff`):

```json
{
  "name": "Support Agent",
  "email": "staff@example.com",
  "password": "a-strong-password"
}
```

Create staff for an admin (superadmin; `adminId` is required):

```json
{
  "name": "Support Agent",
  "email": "staff@example.com",
  "password": "a-strong-password",
  "role": "staff",
  "adminId": "665000000000000000000020"
}
```

Show or hide customer phone numbers for one staff member:

```json
{ "canViewCustomerPhone": true }
```

Send this body to `PATCH /api/admin/users/<staff-id>` as an admin managing that
staff member, or as a superadmin. New and migrated staff default to
`canViewCustomerPhone: false`.

## Dart API client example

The following compact client persists the token securely, adds bearer
authentication, and reports non-2xx responses. Add app-specific retry,
logging, and state-management policy around it as needed.

```dart
import 'dart:convert';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

typedef JsonMap = Map<String, dynamic>;

class ApiException implements Exception {
  ApiException(this.statusCode, this.message);
  final int statusCode;
  final String message;

  @override
  String toString() => 'API $statusCode: $message';
}

class WhatsAppApi {
  WhatsAppApi({
    required String baseUrl,
    FlutterSecureStorage storage = const FlutterSecureStorage(),
    http.Client? client,
  })  : _baseUrl = baseUrl.replaceFirst(RegExp(r'/$'), ''),
        _storage = storage,
        _client = client ?? http.Client();

  final String _baseUrl;
  final FlutterSecureStorage _storage;
  final http.Client _client;
  String? _token;

  void close() => _client.close();

  Future<JsonMap> _request(
    String method,
    String path, {
    Map<String, String>? query,
    JsonMap? body,
    bool authenticated = true,
  }) async {
    final uri = Uri.parse('$_baseUrl$path').replace(queryParameters: query);
    final request = http.Request(method, uri)
      ..headers['Accept'] = 'application/json';
    if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }

    if (authenticated) {
      _token ??= await _storage.read(key: 'whatsappSessionToken');
      if (_token != null) {
        request.headers['Authorization'] = 'Bearer $_token';
      }
    }

    final streamed = await _client.send(request);
    final response = await http.Response.fromStream(streamed);
    final decoded = jsonDecode(response.body);
    if (decoded is! Map<String, dynamic>) {
      throw const FormatException('Expected a JSON object from the API');
    }
    if (response.statusCode == 401) {
      await clearSession();
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw ApiException(
        response.statusCode,
        decoded['message']?.toString() ?? 'Request failed',
      );
    }
    return decoded;
  }

  Future<JsonMap> login(String email, String password) async {
    final response = await _request(
      'POST',
      '/api/auth/login',
      authenticated: false,
      body: {'email': email, 'password': password},
    );
    final data = Map<String, dynamic>.from(response['data'] as Map);
    _token = data['token'] as String;
    await _storage.write(key: 'whatsappSessionToken', value: _token);
    return Map<String, dynamic>.from(data['user'] as Map);
  }

  Future<JsonMap> me() => _request('GET', '/api/auth/me');

  Future<void> logout() async {
    try {
      await _request('POST', '/api/auth/logout');
    } finally {
      await clearSession();
    }
  }

  Future<void> clearSession() async {
    _token = null;
    await _storage.delete(key: 'whatsappSessionToken');
  }

  Future<JsonMap> conversations({
    String? status,
    String? after,
    int limit = 50,
  }) {
    final query = <String, String>{'limit': '$limit'};
    if (status != null) query['status'] = status;
    if (after != null) query['after'] = after;
    return _request('GET', '/api/conversations', query: query);
  }

  Future<JsonMap> contacts({
    String? search,
    String? after,
    int limit = 50,
  }) {
    final query = <String, String>{'limit': '$limit'};
    if (search != null && search.isNotEmpty) query['search'] = search;
    if (after != null) query['after'] = after;
    return _request('GET', '/api/contacts', query: query);
  }

  Future<JsonMap> savedContacts({
    String? userId,
    String? after,
    int limit = 50,
  }) {
    final query = <String, String>{'limit': '$limit'};
    if (userId != null) query['userId'] = userId;
    if (after != null) query['after'] = after;
    return _request('GET', '/api/saved-contacts', query: query);
  }

  Future<JsonMap> createSavedContact({
    required String name,
    required String phoneNumber,
    String? userId,
  }) {
    final body = <String, dynamic>{
      'name': name.trim(),
      'phoneNumber': phoneNumber.trim(),
      if (userId != null) 'userId': userId,
    };
    return _request('POST', '/api/saved-contacts', body: body);
  }

  Future<JsonMap> updateSavedContact(
    String contactId, {
    String? name,
    String? phoneNumber,
  }) {
    final body = <String, dynamic>{
      if (name != null) 'name': name.trim(),
      if (phoneNumber != null) 'phoneNumber': phoneNumber.trim(),
    };
    return _request('PATCH', '/api/saved-contacts/$contactId', body: body);
  }

  Future<JsonMap> deleteSavedContact(String contactId) =>
      _request('DELETE', '/api/saved-contacts/$contactId');

  Future<JsonMap> pushDevices() =>
      _request('GET', '/api/notifications/devices');

  Future<JsonMap> registerPushDevice({
    required String token,
    required String platform,
    required bool enabled,
  }) =>
      _request(
        'POST',
        '/api/notifications/devices',
        body: {'token': token, 'platform': platform, 'enabled': enabled},
      );

  Future<JsonMap> setPushDeviceEnabled(String deviceId, bool enabled) =>
      _request(
        'PATCH',
        '/api/notifications/devices/$deviceId',
        body: {'enabled': enabled},
      );

  Future<JsonMap> unregisterPushDevice(String deviceId) =>
      _request('DELETE', '/api/notifications/devices/$deviceId');

  Future<JsonMap> messages(
    String conversationId, {
    int limit = 50,
    String? before,
  }) {
    final query = <String, String>{'limit': '$limit'};
    if (before != null) query['before'] = before;
    return _request(
      'GET',
      '/api/conversations/$conversationId/messages',
      query: query,
    );
  }

  Future<JsonMap> updateConversation(String conversationId, String status) =>
      _request(
        'PATCH',
        '/api/conversations/$conversationId',
        body: {'status': status},
      );

  Future<JsonMap> users({
    int limit = 50,
    String? after,
    String? role,
    String? adminId,
  }) {
    final query = <String, String>{'limit': '$limit'};
    if (after != null) query['after'] = after;
    if (role != null) query['role'] = role;
    if (adminId != null) query['adminId'] = adminId;
    return _request('GET', '/api/admin/users', query: query);
  }

  Future<JsonMap> createAccount(JsonMap account) =>
      _request('POST', '/api/admin/users', body: account);

  Future<JsonMap> updateAccount(String userId, JsonMap changes) =>
      _request('PATCH', '/api/admin/users/$userId', body: changes);

  Future<JsonMap> whatsappSettings({String? userId}) {
    final query = userId == null ? null : {'userId': userId};
    return _request('GET', '/api/settings/whatsapp', query: query);
  }

  Future<JsonMap> saveWhatsAppSettings(JsonMap config) =>
      _request('PUT', '/api/settings/whatsapp', body: config);

  Future<JsonMap> deactivateWhatsAppSettings({String? userId}) =>
      _request(
        'DELETE',
        '/api/settings/whatsapp',
        body: userId == null ? null : {'userId': userId},
      );

  Future<JsonMap> sendTextToConversation(String conversationId, String text) =>
      _request(
        'POST',
        '/api/whatsapp/send',
        body: {'conversationId': conversationId, 'text': text},
      );

  Future<JsonMap> sendBulkToConversations(
    List<String> conversationIds,
    String text,
  ) =>
      _request(
        'POST',
        '/api/whatsapp/send/bulk',
        body: {'conversationIds': conversationIds, 'text': text},
      );

  Future<JsonMap> sendTextToNumber(String to, String text) =>
      _request('POST', '/api/whatsapp/send', body: {'to': to, 'text': text});

  Future<JsonMap> sendBulkToNumbers(List<String> recipients, String text) =>
      _request(
        'POST',
        '/api/whatsapp/send/bulk',
        body: {'recipients': recipients, 'text': text},
      );

  Future<JsonMap> setStaffPhoneVisibility(
    String staffId,
    bool canViewCustomerPhone,
  ) =>
      _request(
        'PATCH',
        '/api/admin/users/$staffId',
        body: {'canViewCustomerPhone': canViewCustomerPhone},
      );

  Future<http.Response> exportReport({
    required String type,
    String? userId,
  }) async {
    final query = <String, String>{'type': type};
    if (userId != null) query['userId'] = userId;
    final uri = Uri.parse('$_baseUrl/api/admin/exports')
        .replace(queryParameters: query);
    _token ??= await _storage.read(key: 'whatsappSessionToken');
    final response = await _client.get(uri, headers: {
      'Accept': 'text/csv',
      if (_token != null) 'Authorization': 'Bearer $_token',
    });
    if (response.statusCode == 401) {
      await clearSession();
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      var message = 'Report export failed';
      try {
        final decoded = jsonDecode(utf8.decode(response.bodyBytes));
        if (decoded is Map<String, dynamic> && decoded['message'] != null) {
          message = decoded['message'].toString();
        }
      } on FormatException {
        // Keep the generic message when the error body is not JSON.
      }
      throw ApiException(response.statusCode, message);
    }
    return response;
  }
}
```

`GET /api/conversations` returns an envelope such as:

```json
{
  "success": true,
  "data": [],
  "nextCursor": "opaque-cursor-or-null"
}
```

Use the `nextCursor` at the envelope level (not inside `data`) as `after` on
the next request. Keep the current filters and `limit` unchanged between
pages. Stop when `nextCursor` is `null`. `GET /api/contacts` uses the same
pagination contract. `GET /api/admin/users` also returns `nextCursor`; retain
the current `role` and `adminId` filters when requesting subsequent pages.
Message pagination is different: send the message endpoint's `nextCursor` as
the next request's `before` value.

## Saved contacts: Flutter flow

Saved contacts are address-book entries, separate from WhatsApp customer
records returned by `GET /api/contacts`.

### Role-aware screen behavior

| Signed-in role | Flutter behavior |
|---|---|
| `staff` | Show/manage their own saved contacts. Do not send `userId` when listing, creating, or editing contacts. |
| `admin` | Show/manage their own saved contacts. Team members' saved names can still appear in the shared inbox, but their saved contact records are not listed in this user's address book. |
| `superadmin` | Load `/api/admin/users`, let the operator select a user (or "All users"), then call `/api/saved-contacts` with that user's `userId` or omit it to list all. Include `userId` when saving a contact for the selected user. In "All users" mode, omit `userId` to save a contact to the superadmin's own address book, or require the operator to choose an owner. Superadmins can edit or delete any returned contact. |

The backend enforces ownership. Hiding an edit/delete action is a UI affordance,
not an authorization boundary. Do not pass another user's `userId` from an
admin or staff client; the API rejects that request with `403`.

### List and paginate

Call `savedContacts()` on the contacts/address-book screen. The response is
`{ "success": true, "data": [<contact>], "nextCursor": "<cursor-or-null>" }`.
Append the next page using the same `userId` and `limit` plus the previous
`nextCursor` as `after`; stop when it is `null`. A contact has this shape:

```json
{
  "_id": "665000000000000000000011",
  "userId": "665000000000000000000010",
  "name": "Alex Rivera",
  "phoneNumber": "14155552671",
  "createdAt": "2026-01-15T10:20:30.000Z",
  "updatedAt": "2026-01-15T10:20:30.000Z"
}
```

For superadmin "All users", omit `userId` and keep that same filter for every
page. For a selected user, include the selected ID on every page request.
Use `_id` for later edit/delete requests; `userId` identifies the owner.

An optional Dart data model for the response:

```dart
class SavedContact {
  const SavedContact({
    required this.id,
    required this.userId,
    required this.name,
    required this.phoneNumber,
    required this.createdAt,
    required this.updatedAt,
  });

  final String id;
  final String userId;
  final String name;
  final String? phoneNumber;
  final DateTime createdAt;
  final DateTime updatedAt;

  factory SavedContact.fromJson(Map<String, dynamic> json) => SavedContact(
        id: json['_id'] as String,
        userId: json['userId'] as String,
        name: json['name'] as String,
        phoneNumber: json['phoneNumber'] as String?,
        createdAt: DateTime.parse(json['createdAt'] as String),
        updatedAt: DateTime.parse(json['updatedAt'] as String),
      );
}
```

### Create, edit, and delete

1. Show a form with a required display name and international phone number.
2. Before sending, trim the name and give immediate feedback if it is empty or
   longer than 100 characters. For the phone input, allow a leading `+` and
   common formatting characters (`space`, `(`, `)`, `.`, `-`); after removing
   those characters, require 7-15 digits with a non-zero first digit, and
   reject raw input longer than 30 characters. Reject letters and extensions.
   The backend repeats validation and is authoritative.
3. Call `createSavedContact`. For a normal admin/staff user omit `userId`; for
   a superadmin creating on another user's behalf include the selected
   `userId`. On `201`, replace/refresh the affected list from the response.
4. For edits call `updateSavedContact` with only changed `name` and/or
   `phoneNumber`. Never send `userId` in PATCH; ownership cannot be changed.
5. Confirm before deleting, then call `deleteSavedContact`. Remove the entry
   from local state only after the API succeeds.
6. If the API returns `409`, tell the user that number is already in that
   owner's address book. Show `400` validation messages; on `401` clear the
   session and return to login; show `403` as a permission issue and `404` as
   a missing/deleted contact. Do not treat a failed request as success.

The server stores phone numbers as digits only. A displayed number can
therefore be formatted for readability in Flutter, but use the server-returned
`phoneNumber` as the canonical value for any later edit.
For staff with `canViewCustomerPhone: false`, the API returns
`phoneNumber: null` for saved contacts as well; model it as nullable and keep
the name visible. This applies to list, create, and update responses.

### Show saved names in chats

`GET /api/conversations` already resolves saved contacts. When there is a
match, both `conversation['contactId']['name']` and
`conversation['savedContact']['name']` contain the saved name. Use this
display fallback:

```dart
String conversationTitle(Map<String, dynamic> conversation) {
  final saved = conversation['savedContact'];
  final contact = conversation['contactId'];
  final savedName = saved is Map ? saved['name']?.toString() : null;
  final contactName = contact is Map ? contact['name']?.toString() : null;
  final profileName = contact is Map ? contact['profileName']?.toString() : null;
  final phone = contact is Map ? contact['phoneNumber']?.toString() : null;
  for (final value in [savedName, contactName, profileName, phone]) {
    if (value != null && value.trim().isNotEmpty) return value;
  }
  return 'Unknown contact';
}
```

For staff without `canViewCustomerPhone`, `phoneNumber` and
`whatsappUserId` remain `null`, even when a saved contact matches. Do not
reconstruct or expose a hidden number from another API response. Admins and
staff share the inbox, so a saved name from a team member may be visible on a
matching chat even though that member's full address-book entry is not
available in the current user's saved-contact list. If duplicate team entries
match, the backend chooses the signed-in user's entry first, then the
conversation owner's, then the most recently updated entry.

## Firebase push notifications: Flutter flow

Push preferences are per device. The device token and enable state are
registered against the signed-in user; every role (`staff`, `admin`, and
`superadmin`) can manage their own devices. The API never returns the FCM
token from its device-list endpoint.

### Register and manage a device

1. After Firebase initialization, request notification permission and call
   `FirebaseMessaging.instance.getToken()`. Do not send an empty token.
2. After login, call `registerPushDevice` with that token, platform
   (`android` or `ios`), and the user's current on/off choice. The API returns
   `data._id`; store this device ID in secure storage for the active account.
   The token itself is managed by Firebase and must not be logged.
3. Use `pushDevices()` to populate the account's device settings. It returns
   public device metadata only, so render labels from `platform`,
   `lastRegisteredAt`, and `enabled`.
4. When this device's switch changes, call
   `setPushDeviceEnabled(deviceId, enabled)`. This affects only that device.
   Disabling is allowed even if Firebase server credentials are unavailable.
   Enabling returns `503` until the backend Firebase service account is
   configured.
5. Listen to `FirebaseMessaging.instance.onTokenRefresh`. Register the new
   token, persist the returned device ID, and unregister the old device ID
   after the new registration succeeds if it changed. This prevents stale
   registrations from accumulating.
6. Before signing out, call `unregisterPushDevice(deviceId)` while the bearer
   session is still valid, then call `/api/auth/logout`. If logout happens
   without unregistering, that device can continue receiving generic pushes
   until its token is removed or reassigned.

The server upserts a registration by FCM token. If the same app installation
signs in as another account, registering its token moves that device to the
new authenticated user. Never include a service-account JSON key in the
Flutter app; only the backend uses that secret. The API requires an
authenticated bearer session. It returns `201` on registration and does not
include the FCM token in the response. Invalid request data returns `400`,
an expired/missing login returns `401`, and enabling push while the backend
Firebase Admin credentials are unavailable returns `503`. A device can still
be disabled or unregistered when the backend has no Firebase credentials.

Typical registration code:

```dart
import 'dart:io';
import 'package:firebase_messaging/firebase_messaging.dart';

Future<String> registerCurrentDevice(
  WhatsAppApi api, {
  required bool enabled,
}) async {
  final token = await FirebaseMessaging.instance.getToken();
  if (token == null || token.isEmpty) {
    throw StateError('Firebase did not provide a device token');
  }
  final response = await api.registerPushDevice(
    token: token,
    platform: Platform.isIOS ? 'ios' : 'android',
    enabled: enabled,
  );
  final device = Map<String, dynamic>.from(response['data'] as Map);
  return device['_id'] as String;
}
```

Request permission in the UI before calling this method, and pass `enabled:
true` only when the user opted in and OS permission is granted. If permission
is denied, show the setting as off and provide an OS settings link rather than
repeatedly prompting. A server `503` is different: keep the user's requested
preference visible, show that push is not configured on the server, and allow
retry after deployment configuration is fixed.

When listening to `onTokenRefresh`, register the new token first. If it returns
a different device ID, unregister the old ID after the new registration has
succeeded. If registration fails, keep the old ID so the client can retry or
remove it later; do not delete the working registration first.

### Receive and open notifications

FCM notification payloads display in the system tray while the app is in the
background. While the app is foregrounded, listen to `FirebaseMessaging.onMessage`
and show an in-app banner or a local notification. If using
`flutter_local_notifications`, create the Android channel with ID
`whatsapp_messages` before displaying a foreground notification.

Handle both `FirebaseMessaging.onMessageOpenedApp` and
`FirebaseMessaging.instance.getInitialMessage()` so tapping a notification
opens the right screen. Use the `data.type` and IDs to route:

| `data.type` | Suggested destination |
|---|---|
| `incoming_message` | Open the conversation identified by `conversationId`, then fetch messages. |
| `outbound_delivery_failed` | Open the affected conversation and show its failed message. |
| `conversation_status_changed` | Open the conversation identified by `conversationId`. |
| `user_account_changed` | Open the team/user management screen; `targetUserId` identifies the changed account. |
| `whatsapp_settings_changed` | Open the WhatsApp settings screen; `ownerId` identifies the team. |
| `outbound_send_result` | Show the send result; bulk counts are in `sent` and `failed`. |

The backend sends generic title/body text and does not include message
contents or customer phone numbers in the push payload. For conversation
events, use the authenticated conversation/messages endpoints to load current
data after opening the notification. Push is best-effort, not a replacement
for refreshing or polling the inbox.

In the background, the FCM notification payload is normally displayed by the
operating system; the app can route the user when it is opened from that
notification. In the foreground, the OS does not automatically show a tray
notification, so handle `onMessage` with an in-app banner or a local
notification. The backend sends both notification text and a data payload;
use `data.type` and its IDs for navigation, and fetch current details from the
API. This backend does not send message contents in push data.

Example listener wiring (replace `showForegroundPush` and navigation with
the app's notification/UI state management):

```dart
import 'package:firebase_messaging/firebase_messaging.dart';

void configurePushListeners(
  void Function(RemoteMessage message) showForegroundPush,
  void Function(Map<String, dynamic> data) openDestination,
) {
  FirebaseMessaging.onMessage.listen(showForegroundPush);
  FirebaseMessaging.onMessageOpenedApp.listen(
    (message) => openDestination(message.data),
  );
}

Future<void> handleNotificationLaunch(
  void Function(Map<String, dynamic> data) openDestination,
) async {
  final initialMessage = await FirebaseMessaging.instance.getInitialMessage();
  if (initialMessage != null) openDestination(initialMessage.data);
}
```

### Troubleshooting

| Symptom | Check |
|---|---|
| `getToken()` returns `null` | Confirm Firebase initialization and platform configuration, device connectivity/services, and notification permission. Check Android/iOS Firebase client setup. |
| Device registration returns `503` | The backend is missing `FIREBASE_SERVICE_ACCOUNT_JSON` or has not been restarted/redeployed with the secret. |
| Registration succeeds but no push arrives | Confirm the device is enabled, the server service account and app use the same Firebase project, Android channel exists, and iOS APNs is configured. Check backend logs for FCM delivery errors. |
| Push arrives but tapping does not open the right page | Handle both `onMessageOpenedApp` and `getInitialMessage`; route by `data.type` and fetch the destination using the authenticated API. |
| A device stops receiving pushes after reinstall/token change | Listen to `onTokenRefresh` and register the replacement token. Invalid FCM tokens are deleted by the backend after Firebase reports them as invalid. |

## Sending messages and handling responses

- For staff with phone visibility off, send one message with
  `conversationId`; the backend resolves the recipient number privately.
- For staff bulk sends, send `conversationIds` (1-100 IDs). Do not send a
  `recipients` phone-number array unless phone visibility has been enabled.
- Admins/superadmins and staff with phone visibility enabled may send by `to`
  and use `recipients` for bulk sends.
- The `sendTextToConversation` method also works for admins and superadmins.
  To send directly by number, post `{ "to": "...", "text": "..." }` to
  `/api/whatsapp/send` when permitted.
- The outgoing API response means Meta accepted the send request; it does not
  confirm delivery/read. Refresh or poll message history for webhook-updated
  statuses. There is no WebSocket/SSE endpoint.
- Bulk HTTP `207` is a partial result, not a transport failure. Inspect
  `data.sent`, `data.failed`, and each `data.results` item. Staff results use
  `conversationId`, not a customer number.
- Handle `401` by clearing the local session and returning to sign-in. Show
  `403` as an authorization/role restriction; `400` as input validation;
  `404` as a missing resource; and `502`/`207` according to the response
  envelope.

### Media uploads

Use `http.MultipartRequest` for `/api/whatsapp/send` or
`/api/whatsapp/send/bulk`. Set the bearer `Authorization` header, add the file
in the `file` field, then add `conversationId` (or permitted `to`) and optional
`text` as string fields. For bulk media, send `recipients` as a JSON-encoded
array for users allowed to see numbers; for staff with hidden numbers, send
`conversationIds` as a JSON-encoded array. Do not set the multipart
`Content-Type` manually; the client must generate the boundary. The overall
upload limit is 16 MB and images are limited to 5 MB. See [API.md](./API.md)
for accepted MIME types and remote-media rules.

Example single-file upload (pass a file path returned by the platform file
picker and the session token from secure storage):

```dart
import 'dart:convert';
import 'dart:io';
import 'package:http/http.dart' as http;

Future<Map<String, dynamic>> uploadMediaToConversation({
  required String baseUrl,
  required String sessionToken,
  required String conversationId,
  required File file,
  String? text,
}) async {
  final request = http.MultipartRequest(
    'POST',
    Uri.parse('$baseUrl/api/whatsapp/send'),
  );
  request.headers['Authorization'] = 'Bearer $sessionToken';
  request.fields['conversationId'] = conversationId;
  if (text != null && text.isNotEmpty) request.fields['text'] = text;
  request.files.add(await http.MultipartFile.fromPath('file', file.path));

  final streamed = await request.send();
  final response = await http.Response.fromStream(streamed);
  final decoded = jsonDecode(response.body);
  if (decoded is! Map<String, dynamic>) {
    throw const FormatException('Expected a JSON response');
  }
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw ApiException(
      response.statusCode,
      decoded['message']?.toString() ?? 'Media send failed',
    );
  }
  return decoded;
}
```

For staff with phone visibility off, use `conversationId` as above; do not
replace it with a phone-number field. For bulk media, use
`POST /api/whatsapp/send/bulk` and add a `recipients` field containing
`jsonEncode(recipients)` for visible-number roles, or a `conversationIds`
field containing `jsonEncode(conversationIds)` for phone-hidden staff.
Inspect every bulk result; `207` is a valid partial-success response.

## WhatsApp settings

An admin configures the shared team integration using
`PUT /api/settings/whatsapp`. A staff account can call
`GET /api/settings/whatsapp` to read public config status but cannot edit it.
A superadmin may use `userId` to target an account/team. The response never
contains Meta secrets. When editing an existing config, secret fields can be
omitted to retain their saved values; do not persist them in Flutter storage.

## Complete endpoint reference

The API endpoint list, permissions, payloads, limits, data models, webhook
setup, and error/status details are in [API.md](./API.md). The mobile app does
not call `/webhook/whatsapp`; Meta calls that public callback. Flutter clients
should call only the authenticated `/api/...` endpoints and public status
endpoints as needed.
