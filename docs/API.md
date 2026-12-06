# School Management API

Base URL: `http://localhost:5000/api/v1`

All responses are JSON in one of two shapes:

```json
{ "success": true,  "message": "...", "data": { } }
{ "success": false, "message": "...", "errors": [ { "field": "...", "message": "..." } ] }
```

`errors` appears only on validation and conflict errors, listing every invalid field at once.

## Contents

- [Authentication](#authentication)
- [POST /auth/login](#post-authlogin)
- [POST /auth/change-password](#post-authchange-password)
- [POST /auth/logout](#post-authlogout)
- [POST /schoolRegistration](#post-schoolregistration)
- [GET /schoolBranding/:school_code](#get-schoolbrandingschool_code) (public)
- [GET /getSchools](#get-getschools)
- [GET /getSchool, PUT /updateSchool](#get-getschoolschool_id-put-updateschoolschool_id)
- [POST /saveStudentDetails](#post-savestudentdetails)
- [POST /bulkUploadStudents, GET /downloadStudentTemplate](#post-bulkuploadstudents-get-downloadstudenttemplate)
- [POST /resendLoginDetails](#post-resendlogindetails)
- [PUT /uploadStudentDocuments/:id](#put-uploadstudentdocumentsid)
- [GET /getStudentDetails](#get-getstudentdetails)
- [PUT /updateStudentDetails/:id](#put-updatestudentdetailsid)
- [GET /getParentDetails](#get-getparentdetails)
- [Classes and sections](#classes-and-sections)
- [Academic years](#academic-years)
- [Students in classes and sections](#students-in-classes-and-sections) (placement, section moves, roll numbers, promotion)
- [Class teachers](#class-teachers) (one per class / section per year, any number of classes per teacher, copy from last year, history)
- [Exams and exam schedules](#exams-and-exam-schedules) (class subjects, exams, timetables, parent / student view)
- [Marks and results](#marks-and-results) (marks sheets, Excel, lock / publish, corrections, rank lists, report cards)
- [Student fees](#student-fees) (heads, installments, class fee structure, concessions, collection, receipts, reports, parent view)
- [Periods and timetables](#periods-and-timetables) (timings, working days, class timings, timetable grid, clashes, publish, copy, teacher / family views, PDF)
- [School assistant (chat)](#school-assistant-chat) (rule-based answers from school data, no AI service)
- [Locations: GET /states, GET /districts, GET /cities](#locations)
- [School masters: departments, teacher roles, subjects](#school-masters-departments-teacher-roles-subjects) (incl. [Excel bulk upload](#bulk-upload-excel))
- [Staff: teachers, class teachers, admins, principals](#staff-teachers-class-teachers-admins-principals)
- [GET /health](#get-health)
- [Uploaded files](#uploaded-files)
- [Status codes](#status-codes)
- [Roles](#roles)

---

## Authentication

Protected endpoints need a JWT from [`POST /auth/login`](#post-authlogin), sent as:

```
Authorization: Bearer <token>
```

### Forced password change

Users created with a generated password (school admins from `/schoolRegistration`, parents from `/saveStudentDetails`) start with `ischangepassword = false`, meaning they haven't changed it yet. While it is `false`:

- `POST /auth/login` still works and returns `ischangepassword: false`.
- `POST /auth/change-password` is the **only** protected endpoint they can call.
- Every other protected endpoint returns:

```json
{
  "success": false,
  "message": "You must change your password before continuing",
  "errors": { "code": "PASSWORD_CHANGE_REQUIRED", "action": "POST /api/v1/auth/change-password" }
}
```

Recommended client flow: after login, if `data.ischangepassword` is `false`, show the change-password screen. Then use the **new token** from the change-password response.

After a successful change it becomes `true` and stays `true`. The super admin created by `npm run migrate` starts with `ischangepassword = true`, because its password comes from `.env`.

### Token lifetime

Tokens are valid for **1 hour** (`JWT_EXPIRES_IN`). After that the API returns `401 Token expired, please log in again`, and the client must log in again. There is no refresh token.

Token claims:

| Claim | Type | Description |
|---|---|---|
| `id` | number | `mst_users.id` |
| `user_id` | string | Login ID |
| `name` | string | User's name |
| `role_id` | number | `mst_roles.role_id` |
| `school_id` | number \| null | `null` for the super admin |
| `ischangepassword` | boolean | `true` once the user has changed their password. `false` means only `/auth/change-password` is allowed |
| `iat`, `exp` | number | Issued at / expires at (Unix seconds) |

---

## POST /auth/login

Logs a user in and returns a JWT.

**Auth:** none

**Body:** `application/json`

| Field | Type | Required | Rules |
|---|---|---|---|
| `user_id` | string | Yes | 1–100 characters |
| `password` | string | Yes | 1–255 characters |

**Example**

```bash
curl -X POST http://localhost:5000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"user_id": "NPS001AD5757", "password": "5Dsz*R8SB@"}'
```

**200 OK**

```json
{
  "success": true,
  "message": "Login successful. Please change your password to continue.",
  "data": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "ischangepassword": false,
    "user": {
      "id": 2,
      "user_id": "NPS001AD5757",
      "name": "Ravi Kumar",
      "role_id": 2,
      "role_name": "admin",
      "school_id": 1,
      "school_code": "NPS001",
      "ischangepassword": false
    }
  }
}
```

When `ischangepassword` is `true`, `message` is just `Login successful`. A successful login also updates `mst_users.lastlogin`.

**Errors**

| Status | When | `message` |
|---|---|---|
| 400 | Missing or invalid fields | `Validation failed` |
| 401 | Wrong user ID or password (the same message for both) | `Invalid user ID or password` |
| 403 | User is `InActive` or `Hold` | `Your account is Hold. Contact the administrator.` |
| 403 | The user's role or school is inactive | `Your school is inactive. Contact the administrator.` |

---

## POST /auth/change-password

Changes the logged-in user's password and sets `ischangepassword` to `true`.

**Auth:** Bearer token, any role. This endpoint also accepts users who still have `ischangepassword = false`.

**Body:** `application/json`

| Field | Type | Required | Rules |
|---|---|---|---|
| `current_password` | string | Yes | Must match the user's current password |
| `new_password` | string | Yes | 8–64 characters, with at least one uppercase letter, one lowercase letter, one digit and one special character. No spaces. Must differ from `current_password` |
| `confirm_password` | string | Yes | Must equal `new_password` |

**Example**

```bash
curl -X POST http://localhost:5000/api/v1/auth/change-password \
  -H "Authorization: Bearer <token from login>" \
  -H "Content-Type: application/json" \
  -d '{"current_password": "5Dsz*R8SB@", "new_password": "NewPass#2026", "confirm_password": "NewPass#2026"}'
```

**200 OK**

```json
{
  "success": true,
  "message": "Password changed successfully",
  "data": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "ischangepassword": true
  }
}
```

Use the returned token from now on. The old token still says `ischangepassword: false`, so it stays blocked from other endpoints until it expires.

**Errors**

| Status | When | Example |
|---|---|---|
| 400 | Missing fields, weak password, mismatch, or same as current | `confirm_password does not match new_password` |
| 400 | Wrong `current_password` | `{ "field": "current_password", "message": "current_password is incorrect" }` |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | User became inactive or on hold | `Your account is Hold. Contact the administrator.` |

---

## POST /auth/logout

Logs out **this device**: the token sent with the request stops working at once. Other devices (other tokens of the same user) stay logged in. Also works before the first password change.

**Auth:** Bearer token. **Roles:** any logged-in user.

**Headers:** `Authorization: Bearer <token>`. **Body:** none.

```bash
curl -X POST http://localhost:5000/api/v1/auth/logout \
  -H "Authorization: Bearer <token>"
```

**200 OK**

```json
{ "success": true, "message": "Logged out successfully" }
```

### How it works

- Every token has a unique id (`jti` claim). Logout stores it in `mst_revoked_tokens` with the token's expiry, and every authenticated request checks that table.
- Any later request with that token gets **401** `You have logged out, please log in again`. Log in again for a new token.
- A row is only needed until the token would have expired anyway (`JWT_EXPIRES_IN`, 1 h by default); expired rows are deleted on later logouts.
- To log out **every** device, change the password ([`/auth/change-password`](#post-authchange-password)): all older tokens stop working.

**Errors**

| Status | When | `message` |
|---|---|---|
| 401 | No token, invalid or expired token | `Authorization token missing` / `Invalid token` / `Token expired, please log in again` |
| 401 | The token was already logged out | `You have logged out, please log in again` |
| 403 | User, role or school is no longer active | `Your account is not active. Contact the administrator.` |

---

## POST /schoolRegistration

Registers a school and creates its admin user. The admin's login details are emailed to `school_emailid`.

**Auth:** Bearer token. **Role:** `superAdmin` only.

**Body:** `multipart/form-data` (needed for the logo upload)

| Field | Type | Required | Rules |
|---|---|---|---|
| `school_name` | text | Yes | 2–200 characters |
| `founder_name` | text | Yes | 2–150 characters |
| `school_emailid` | text | Yes | Valid email, stored in lowercase. The admin's credentials are sent here |
| `founder_phone_no` | text | Yes | Indian mobile number: 10 digits starting with 6–9. `+91`, `91` or `0` prefixes, spaces and dashes are accepted. Stored as 10 digits |
| `address` | text | Yes | 5–500 characters |
| `state_id` | text | Yes | `mst_states.state_id` of an active state, from [`GET /states`](#get-states) |
| `district_id` | text | Yes | `mst_districts.district_id`, from [`GET /districts?state_id=`](#get-districtsstate_id). Must belong to `state_id` |
| `city_id` | text | Yes | `mst_citys.city_id`, from [`GET /cities?district_id=`](#get-citiesdistrict_id). Must belong to `district_id` |
| `pincode` | text | Yes | Indian PIN code: 6 digits, not starting with 0. Spaces are ignored |
| `banner_text_color` | text | Yes | Hex color, `#RGB` or `#RRGGBB` |
| `banner_background_color` | text | Yes | Hex color, `#RGB` or `#RRGGBB` |
| `logo` | file | Yes | PNG, JPG or JPEG, max 2 MB (`MAX_LOGO_SIZE_MB`). The file's content is checked, not just its name |
| `school_code` | text | No | 2–20 letters or digits, converted to uppercase. Must not already exist. Generated if empty |
| `school_reg_no` | text | No | Up to 100 characters |

Empty optional fields are treated as not sent.

### What happens

1. **Location.** The state, district and city must exist, be `Active` and belong together. This is checked before anything is saved.
2. **School code.** If `school_code` isn't sent, it's built from the initials of `school_name` plus the next free 3-digit number:

   | `school_name` | Existing codes | New code |
   |---|---|---|
   | Nethaji Public School | none | `NPS001` |
   | Nethaji Public School | `NPS001` | `NPS002` |
   | Narayana (one word) | none | `NAR001` (first 3 letters) |

3. **Logo.** Saved to `uploads/logos/<uuid>.<png|jpg>`. The database stores the key (`logos/<uuid>.png`). The response also gives a full `logo_url`.
4. **School and admin.** Created together in one transaction:
   - `user_id` = school code + `AD` + 4 random digits, e.g. `NPS001AD5757`
   - `role_id` = the `admin` role, `status` = `Active`
   - `name` = `founder_name`, `emailid` = `school_emailid`
   - `ischangepassword` = `false`, so the admin must change the password after first login
   - password: 10 random characters, stored as a bcrypt hash
   - `created_by` / `updated_by` on the school = the super admin's `id`
5. **Email.** The `user_id` and password are emailed to `school_emailid`. If the email is sent, `mst_users.isemailsent` is set to `1`.

If any step before the email fails, nothing is saved and the uploaded logo is deleted.

**Example**

```bash
curl -X POST http://localhost:5000/api/v1/schoolRegistration \
  -H "Authorization: Bearer <superAdmin token>" \
  -F "school_name=Nethaji Public School" \
  -F "founder_name=Ravi Kumar" \
  -F "school_emailid=principal@nethajischool.in" \
  -F "founder_phone_no=+91 98765 43210" \
  -F "address=12 MG Road" \
  -F "state_id=2" \
  -F "district_id=19" \
  -F "city_id=147" \
  -F "pincode=520010" \
  -F "banner_text_color=#FFFFFF" \
  -F "banner_background_color=#1A2B3C" \
  -F "logo=@./logo.png"
```

In Postman: Body → **form-data**. Set `logo` to type **File** and every other field to **Text**.

**201 Created**

```json
{
  "success": true,
  "message": "School registered. Admin login details were emailed.",
  "data": {
    "school": {
      "school_id": 1,
      "school_code": "NPS001",
      "school_name": "Nethaji Public School",
      "logo": "logos/414aab8b-0381-4943-8719-bcb8f4f92a49.png",
      "logo_url": "http://localhost:5000/uploads/logos/414aab8b-0381-4943-8719-bcb8f4f92a49.png",
      "address": "12 MG Road",
      "state_id": 2,
      "state_name": "Andhra Pradesh",
      "district_id": 19,
      "district_name": "NTR",
      "city_id": 147,
      "city_name": "Vijayawada",
      "pincode": "520010",
      "school_reg_no": null,
      "banner_text_color": "#FFFFFF",
      "banner_background_color": "#1A2B3C",
      "school_emailid": "principal@nethajischool.in",
      "founder_name": "Ravi Kumar",
      "founder_phone_no": "9876543210",
      "status": "Active"
    },
    "admin": {
      "id": 2,
      "user_id": "NPS001AD5757",
      "role_id": 2,
      "status": "Active",
      "email_sent": true
    }
  }
}
```

**If the email could not be sent**, the school and admin are still created (status 201). The response then says so and includes the password, so the super admin can pass it on:

```json
{
  "success": true,
  "message": "School registered, but the email could not be sent. Share the temporary password manually.",
  "data": {
    "school": { "...": "..." },
    "admin": {
      "id": 2,
      "user_id": "NPS001AD5757",
      "role_id": 2,
      "status": "Active",
      "email_sent": false,
      "temporary_password": "5Dsz*R8SB@"
    }
  }
}
```

**Errors**

| Status | When | Example |
|---|---|---|
| 400 | Invalid fields or logo | see below |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | Logged-in user isn't a `superAdmin` | `You do not have permission to perform this action` |
| 403 | Logged-in user must change their password first | `You must change your password before continuing` |
| 400 | Unknown / inactive `state_id`, `district_id` or `city_id`, district not in the state, or city not in the district | `Validation failed` (`state_id` / `district_id` / `city_id`) |
| 409 | `school_code` was sent and already exists | `School code "NPS001" already exists` |

Example 400 response:

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [
    { "field": "school_emailid", "message": "school_emailid must be a valid email address" },
    { "field": "founder_phone_no", "message": "founder_phone_no must be a valid 10-digit mobile number" },
    { "field": "pincode", "message": "pincode must be a valid 6-digit PIN code" },
    { "field": "banner_text_color", "message": "banner_text_color must be a hex color like #FFFFFF or #FFF" },
    { "field": "logo", "message": "logo content is not a valid PNG or JPEG image" }
  ]
}
```

Logo error messages:

| Problem | `message` |
|---|---|
| No file sent | `logo is required (PNG, JPG or JPEG)` |
| Wrong type, e.g. GIF | `logo must be a PNG, JPG or JPEG image` |
| Renamed non-image | `logo content is not a valid PNG or JPEG image` |
| Larger than 2 MB | `File is too large (max 2 MB)` |

---

## GET /schoolBranding/:school_code

**Public** (no token): the name, logo and colours of an **Active** school, for the front end's login page and header.
`school_code` is case-insensitive. An unknown or inactive code returns **404** `School not found`.

```bash
curl http://localhost:5000/api/v1/schoolBranding/NPS001
```

```json
{
  "success": true,
  "message": "School branding fetched successfully",
  "data": {
    "school_id": 1,
    "school_code": "NPS001",
    "school_name": "Nethaji Public School",
    "logo_url": "http://localhost:5000/uploads/logos/fbfcb3d4-482f-41e5-86e0-2eca56c148e1.png",
    "banner_text_color": "#FFFFFF",
    "banner_background_color": "#1A2B3C"
  }
}
```

---

## GET /getSchools

Lists all schools, one page at a time, newest first. For the platform super admin only.

**Auth:** Bearer token. **Role:** `superAdmin` only.

**Query parameters** (all optional)

| Parameter | Default | Rules |
|---|---|---|
| `page` | `1` | Positive whole number |
| `limit` | `20` | Positive whole number, at most `100` |
| `search` | none | Up to 100 characters. Partial, case-insensitive match on `school_name`, `school_code`, `school_emailid` or `founder_name` |
| `status` | none | `Active` or `InActive` (case-insensitive). If not sent, both are returned |

**Example**

```bash
curl "http://localhost:5000/api/v1/getSchools?page=1&limit=20" \
  -H "Authorization: Bearer <superAdmin token>"
```

**200 OK**

```json
{
  "success": true,
  "message": "Schools fetched successfully",
  "data": {
    "schools": [
      {
        "school_id": 1,
        "school_code": "NPS001",
        "school_name": "Nethaji Public School",
        "logo": "logos/8d1f….png",
        "logo_url": "http://localhost:5000/uploads/logos/8d1f….png",
        "address": "12 MG Road, Vijayawada",
        "state_id": 2,
        "state_name": "Andhra Pradesh",
        "district_id": 19,
        "district_name": "NTR",
        "city_id": 147,
        "city_name": "Vijayawada",
        "pincode": "520010",
        "school_reg_no": null,
        "banner_text_color": "#FFFFFF",
        "banner_background_color": "#1E3A8A",
        "school_emailid": "school@example.com",
        "founder_name": "Ravi Kumar",
        "founder_phone_no": "9876543210",
        "status": "Active",
        "created_on": "2026-11-28T09:45:03.000Z",
        "updated_on": "2026-11-28T09:45:03.000Z"
      }
    ],
    "pagination": { "page": 1, "limit": 20, "total_records": 1, "total_pages": 1 }
  }
}
```

**No matching schools:** status 200 with `message` `No schools found`, an empty `schools` array and `total_records: 0`.

**Errors**

| Status | When | `message` |
|---|---|---|
| 400 | Invalid `page` / `limit` / `status` | `Validation failed` |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | User isn't `superAdmin` | `You do not have permission to perform this action` |

---

## GET /getSchool/:school_id, PUT /updateSchool/:school_id

**Auth:** Bearer token.

| Endpoint | Who |
|---|---|
| `GET /getSchool/:school_id` | `superAdmin` (any school), `admin` / `principal` (own school only; another id returns **404**) |
| `PUT /updateSchool/:school_id` | `superAdmin` (any school, all fields including `status`), `admin` (own school, every field except `status`) |

`GET` returns the same fields as one row of [`/getSchools`](#get-getschools) (with `logo_url` and state / district / city names).

`PUT` is a **partial update**: only the fields sent, and different from what is stored, change. Send `multipart/form-data` (needed for a new `logo`) or JSON.

| Field | Rules |
|---|---|
| `school_name`, `founder_name`, `school_emailid`, `founder_phone_no`, `school_reg_no`, `banner_text_color`, `banner_background_color`, `address`, `state_id`, `district_id`, `city_id`, `pincode` | Same rules as [`/schoolRegistration`](#post-schoolregistration). State / district / city are checked together when any of them changes |
| `logo` | Optional file (PNG / JPG, content checked). Replaces the old logo; the old file is deleted after the change is saved |
| `status` | `Active` or `InActive`, **super admin only** (an admin gets **403**). `InActive` blocks every login of the school |
| `school_code` | **Can't change** (registration numbers and login IDs are built from it); ignored if sent |

Empty values count as not sent. At least one field or a logo must be sent (**400**). The school's logins (e.g. the admin's email) are not changed.

```bash
curl -X PUT http://localhost:5000/api/v1/updateSchool/1 \
  -H "Authorization: Bearer <superAdmin or the school's admin token>" \
  -F "school_name=Nethaji Public School" \
  -F "banner_background_color=#0E4D64" \
  -F "banner_text_color=#FFD166" \
  -F "logo=@./new-logo.png"
```

**200 OK**

```json
{
  "success": true,
  "message": "School updated successfully",
  "data": {
    "school": { "school_id": 1, "school_code": "NPS001", "school_name": "Nethaji Public School", "logo_url": "http://localhost:5000/uploads/logos/<new>.png", "...": "same fields as /getSchools" },
    "changed_fields": ["banner_text_color", "banner_background_color", "logo"]
  }
}
```

If nothing differs, `message` is `Nothing changed` and `changed_fields` is `[]`. Errors: **400** invalid fields / district not in state / bad logo, **403** status by an admin or role not allowed, **404** school not found (or not the admin's own).

---

## POST /saveStudentDetails

Saves a student and generates their registration number. The family is identified by `father_addhar_no` or `mother_addhar_no`: a new family gets a `mst_parent` row and a parent login (emailed to `email_id`); a sibling of an existing student is linked to the existing parent. Every student also gets their own login (`user_id` = `st_registration_no`), emailed to the parent's email.

**Auth:** Bearer token. **Roles:** `superAdmin` (any school), or `admin`, `principal`, `classTeacher` (own school only).

**Headers**

| Header | Required | Rules |
|---|---|---|
| `Authorization` | Yes | `Bearer <token>` |
| `school_id` | Yes | Must equal the logged-in user's `school_id` |
| `school_code` | Yes | Must be the code of that school (case-insensitive) |

> The header names contain underscores. nginx drops such headers by default, so set `underscores_in_headers on;` if the API runs behind nginx.

**Body:** JSON (`Content-Type: application/json`). **Every field is mandatory.** Send Aadhaar numbers, phone numbers and the PIN code as strings; `state_id`, `district_id` and `city_id` may be numbers or strings. Form-data or urlencoded bodies are rejected with 400 (`Send the body as JSON with the header Content-Type: application/json`). No files: the student's Aadhaar copy and photo are uploaded later by the parent or the student with [`PUT /uploadStudentDocuments/:id`](#put-uploadstudentdocumentsid).

| Field | Type | Rules |
|---|---|---|
| `first_name` | string | 2–100 characters: letters, spaces and `.`, `'`, `-` |
| `st_dob` | string | Date `YYYY-MM-DD`. The student must be 2–25 years old |
| `gender` | string | `Male`, `Female` or `Other` (case-insensitive) |
| `blood_group` | string | `A+`, `A-`, `B+`, `B-`, `AB+`, `AB-`, `O+`, `O-` (case-insensitive) |
| `father_name` | string | 2–150 characters: letters, spaces and `.`, `'`, `-`. Saved in `mst_parent`; also the parent login's `name` |
| `mother_name` | string | Same rules as `father_name` |
| `father_phone_no` | string | Indian mobile number: 10 digits starting with 6–9. `+91`, `91` or `0` prefixes, spaces and dashes are accepted. Stored as 10 digits |
| `mother_phone_no` | string | Same rules as `father_phone_no` |
| `email_id` | string | Valid email, stored in lowercase. Saved as `mst_parent.emailid` and the parent login's `emailid`. The parent's login details are sent here |
| `st_addhar_no` | string | Aadhaar number: 12 digits, not starting with 0 or 1, with a valid check digit (Verhoeff). Spaces and dashes are ignored |
| `father_addhar_no` | string | Same rules. Must differ from the student's and mother's. Identifies the family within the school (see step 4) |
| `mother_addhar_no` | string | Same rules. Must differ from the student's and father's. Also identifies the family (see step 4) |
| `nationality` | string | 2–50 characters |
| `religion` | string | 2–50 characters |
| `caste` | string | 2–50 characters: letters, digits, spaces and `( ) . / -`, e.g. `BC-A` |
| `address` | string | 5–500 characters. Saved in `mst_parent` |
| `state_id` | number | `mst_states.state_id` of an active state |
| `district_id` | number | `mst_districts.district_id`. Must belong to `state_id` |
| `city_id` | number | `mst_citys.city_id`. Must belong to `district_id` |
| `pin_code` | string | Indian PIN code: 6 digits, not starting with 0. Spaces are ignored |
| `admission_date` | string | Date `YYYY-MM-DD`. Not in the future (India time) and after `st_dob` |
| `class_id` | number | The class the student joins: an Active class of the school ([`GET /getClasses`](#get-getclasses)). Saved as `join_class_id` |
| `section_id` | number | Required when the class has sections ([`GET /getSections`](#get-getsections)), and must be one of them; leave out when the class has none |

The file type is checked from the file's content, not its name or the client's content type. Fields such as `status`, `created_by` and `st_registration_no` are set by the server, and if sent they are ignored.

### What happens

1. **Checks.** The token's school must match the headers, and the school must exist and be `Active`. The state, district and city must exist and belong together.
2. **Duplicate check.** If the same school (`school_id` + `school_code`) already has a student with this `st_addhar_no`, nothing is saved and the API returns **409 Student already exists**.
3. **Registration number.** `st_registration_no` = school code + `ST` + the school's next 4-digit number:

   | School code | Existing students | New number |
   |---|---|---|
   | `HPS001` | none | `HPS001ST0001` |
   | `HPS001` | `HPS001ST0001`, `HPS001ST0002` | `HPS001ST0003` |
   | `HPS001` | up to `HPS001ST9999` | `HPS001ST10000` |

   The school's row is locked while the number is chosen, so two saves at the same moment never get the same number.
4. **Parent.** The school is searched for a `mst_parent` row whose `father_aadhar_no` equals `father_addhar_no` **or** whose `mother_aadhar_no` equals `mother_addhar_no`:
   - **Found** (a sibling is already registered): the student is linked to that `parent_id`. No parent row or login is created, no email is sent, and the parent fields, `address` and `email_id` in the request are not saved (the stored parent details are kept).
   - **Not found**: created in the same transaction as the student:
     - Login in `mst_users`: `user_id` = school code + `PA` + the next 4-digit number (`HPS001PA0001`, `HPS001PA0002`, ...), `role_id` = the `parent` role, `name` = `father_name`, `emailid` = `email_id`, `school_id` = the school, `status` = `Active`
     - Password: 10 random characters, stored as a bcrypt hash. `ischangepassword` = `false`, so the parent must change it after first login
     - Parent in `mst_parent`: `school_id`, `user_id` = the new `mst_users.id`, `father_name`, `mother_name`, `father_ph_no`, `mother_ph_no`, `father_aadhar_no`, `mother_aadhar_no`, `address`, `emailid` (= `email_id`)
   - **Father's number matches one family and mother's number another:** nothing is saved, **409 Father and mother Aadhaar numbers belong to different families**.
5. **Student.** Saved in `mst_student` with `parent_id`, `join_class_id` = `class_id`, `st_addhar_path` / `st_photo_path` = `null` (until uploaded), `status` = `Active`, `created_by` / `updated_by` = the logged-in user's `id`. Parent details, `address` and `email_id` are not stored on the student row.
   **Class.** The student is placed in `class_id` / `section_id` for the school's **current academic year** with the section's next roll number (see [Students in classes and sections](#students-in-classes-and-sections)). The school must have a current year and the section must have room (`max_strength`).
6. **Student login.** Created in the same transaction, for every student (new or existing family):
   - Login in `mst_users`: `user_id` = `st_registration_no` (e.g. `HPS001ST0001`), `role_id` = the `student` role, `name` = `first_name`, `emailid` = the parent's email (`mst_parent.emailid`), `school_id` = the school, `status` = `Active`
   - Password: 10 random characters, stored as a bcrypt hash. `ischangepassword` = `false`, so the student must change it after first login
   - With it the student can upload their own documents ([`PUT /uploadStudentDocuments/:id`](#put-uploadstudentdocumentsid))
7. **Emails**, both to `mst_parent.emailid`:
   - New parent only: the parent's `user_id` and password.
   - Always: the student's `user_id` and password.

   For each email that is sent, that login's `mst_users.isemailsent` is set to `1`.

If any step before the email fails, nothing is saved.

**Example**

```bash
curl -X POST http://localhost:5000/api/v1/saveStudentDetails \
  -H "Authorization: Bearer <admin / principal / classTeacher token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{
    "first_name": "Ravi",
    "st_dob": "2015-06-10",
    "gender": "Male",
    "blood_group": "B+",
    "father_name": "K. Suresh",
    "mother_name": "Lakshmi",
    "father_phone_no": "9876543210",
    "mother_phone_no": "+91 98765 43211",
    "email_id": "parent@example.com",
    "st_addhar_no": "2345 6789 0124",
    "father_addhar_no": "345678901238",
    "mother_addhar_no": "456789012341",
    "nationality": "Indian",
    "religion": "Hindu",
    "caste": "BC-A",
    "address": "12 MG Road, Vijayawada",
    "state_id": 2,
    "district_id": 19,
    "city_id": 147,
    "pin_code": "520010",
    "admission_date": "2026-06-01",
    "class_id": 7,
    "section_id": 12
  }'
```

In Postman: Body → **raw → JSON**. Add `school_id` and `school_code` under **Headers**.

The IDs above are Andhra Pradesh (`state_id` 2), NTR district (19) and Vijayawada (147) on a database seeded by `npm run migrate`. Get real IDs from the [location endpoints](#locations), because they depend on insert order.

**201 Created**

```json
{
  "success": true,
  "message": "Student saved. Parent login HPS001PA0001 created; student login HPS001ST0001 created. Login details were emailed.",
  "data": {
    "student": {
      "id": 1,
      "st_registration_no": "HPS001ST0001",
      "school_id": 1,
      "school_code": "HPS001",
      "first_name": "Ravi",
      "st_dob": "2015-06-10",
      "gender": "Male",
      "blood_group": "B+",
      "parent_id": 1,
      "st_addhar_no": "XXXXXXXX0124",
      "nationality": "Indian",
      "religion": "Hindu",
      "caste": "BC-A",
      "state_id": 2,
      "district_id": 19,
      "city_id": 147,
      "pin_code": "520010",
      "admission_date": "2026-06-01",
      "join_class_id": 7,
      "current_class": {
        "academic_year_id": 1,
        "year_name": "2026-27",
        "class_id": 7,
        "class_name": "5",
        "section_id": 12,
        "section_name": "A",
        "roll_no": 31,
        "display": "5-A-31",
        "status": "Studying"
      },
      "st_addhar_path": null,
      "st_photo_path": null,
      "status": "Active",
      "created_by": 2,
      "parent": {
        "parent_id": 1,
        "school_id": 1,
        "father_name": "K. Suresh",
        "mother_name": "Lakshmi",
        "father_ph_no": "9876543210",
        "mother_ph_no": "9876543211",
        "father_aadhar_no": "XXXXXXXX1238",
        "mother_aadhar_no": "XXXXXXXX2341",
        "address": "12 MG Road, Vijayawada",
        "emailid": "parent@example.com",
        "created_on": "2026-11-28T09:45:03.000Z",
        "updated_on": "2026-11-28T09:45:03.000Z"
      }
    },
    "parent": {
      "parent_id": 1,
      "is_new_parent": true,
      "id": 3,
      "user_id": "HPS001PA0001",
      "role_id": 5,
      "status": "Active",
      "email_sent": true
    },
    "student_login": {
      "id": 4,
      "user_id": "HPS001ST0001",
      "role_id": 7,
      "status": "Active",
      "email_sent": true
    }
  }
}
```

Aadhaar numbers are always returned masked (only the last 4 digits are shown). `student.parent` is the student's `mst_parent` row (same shape as [`/getParentDetails`](#get-getparentdetails)): the father / mother details, `address` and `emailid` are returned there, not on the student. `data.parent` (outside `student`) is the parent's login: `is_new_parent`, `user_id`, `email_sent` and so on. `data.student_login` is the student's new login.

**If the parent already exists** (same `father_addhar_no` or `mother_addhar_no` in this school), the message is `Student saved. Linked to the existing parent HPS001PA0001; student login HPS001ST0002 created. ...`, `is_new_parent` is `false` and `data.parent.email_sent` is `false` (no parent email is sent). The student login is still created and emailed.

**If an email could not be sent**, the student and logins are still created (status 201). The response then says so and includes that login's password as `temporary_password`, so staff can pass it on:

```json
{
  "success": true,
  "message": "Student saved. Parent login HPS001PA0001 created; student login HPS001ST0001 created. Some login details could not be emailed: share the temporary password(s) manually.",
  "data": {
    "student": { "...": "..." },
    "parent": {
      "parent_id": 1,
      "is_new_parent": true,
      "id": 3,
      "user_id": "HPS001PA0001",
      "role_id": 5,
      "status": "Active",
      "email_sent": false,
      "temporary_password": "9i2*?D2Faw"
    },
    "student_login": {
      "id": 4,
      "user_id": "HPS001ST0001",
      "role_id": 7,
      "status": "Active",
      "email_sent": false,
      "temporary_password": "Qw7#kP2m!x"
    }
  }
}
```

**Errors**

| Status | When | `message` |
|---|---|---|
| 400 | Missing or invalid headers or fields, or the body isn't JSON | `Validation failed` (see below) |
| 400 | `school_id` and `school_code` don't belong to the same school | `Validation failed` (`headers.school_code`) |
| 400 | District not in the state, or city not in the district | `Validation failed` (`district_id` / `city_id`) |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | User's role isn't `superAdmin`, `admin`, `principal` or `classTeacher` | `You do not have permission to perform this action` |
| 403 | `school_id` header isn't the user's own school (not checked for `superAdmin`) | `You can only access students of your own school` |
| 403 | The school is inactive | `This school is inactive` |
| 403 | User must change their password first | `You must change your password before continuing` |
| 409 | A student with this `st_addhar_no` already exists in the school | `Student already exists` |
| 400 | `class_id` not an Active class of the school; `section_id` missing for a class with sections, or not a section of that class | `Validation failed` (`class_id` / `section_id`) |
| 409 | The section is full (`max_strength`) | `Section 5-A is full` |
| 409 | The school has no current academic year | `This school has no current academic year. Create one with POST /createAcademicYear` |

Example 400 response:

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [
    { "field": "headers.school_id", "message": "school_id header is required" },
    { "field": "st_addhar_no", "message": "st_addhar_no is not a valid Aadhaar number (check digit mismatch)" },
    { "field": "father_addhar_no", "message": "father_addhar_no must be different from st_addhar_no" },
    { "field": "admission_date", "message": "admission_date cannot be in the future" }
  ]
}
```

Example 409 response:

```json
{
  "success": false,
  "message": "Student already exists",
  "errors": [
    { "field": "st_addhar_no", "message": "A student with this Aadhaar number already exists in this school" }
  ]
}
```

---

## POST /bulkUploadStudents, GET /downloadStudentTemplate

Saves many students from one Excel file. **Every row is saved exactly like [`POST /saveStudentDetails`](#post-savestudentdetails)**: the same fields and rules, the same family matching by father's / mother's Aadhaar, a parent login for each new family and a student login for every student.

**Auth:** Bearer token. **Roles:** `superAdmin` (any school), or `admin`, `principal`, `classTeacher` (own school only).

**Headers:** `Authorization`, `school_id`, `school_code` (as for `/saveStudentDetails`).

### GET /downloadStudentTemplate

Downloads the blank template `students_bulk_upload_template.xlsx`:

- Sheet **Students**: row 1 holds the column names (the `/saveStudentDetails` fields; dark blue = required). `gender` and `blood_group` have drop-downs. Every cell is text.
- Sheet **Instructions**: each column's rules and an example value.

```bash
curl -OJ http://localhost:5000/api/v1/downloadStudentTemplate \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001"
```

The file is built by `npm run templates` from `src/constants/bulk-templates.ts` (404 if it hasn't been generated on the server).

### POST /bulkUploadStudents

**Body:** `multipart/form-data` with one field `file`: the filled template as `.xlsx` (max `MAX_BULK_FILE_SIZE_MB`, 5 MB). At most `MAX_STUDENT_BULK_ROWS` students per file (default **100**).

- Type dates as text `YYYY-MM-DD` (e.g. `2015-06-10`), and `state_id` / `district_id` / `city_id` as numbers from the [location endpoints](#locations).
- Class: the file has **`class_name`** and **`section_name`** (names, not ids), matched without regard to case against the school's Active classes and sections. `section_name` is required when the class has sections and must be empty when it has none. Students are placed in the current academic year and get the section's next roll numbers in file order.
- Siblings: give each sibling's row the same `father_addhar_no` (or `mother_addhar_no`). They share one `mst_parent` row and one parent login; the first row's parent details are saved.
- No files: the Aadhaar copy and photo are uploaded later by the parent / student ([`PUT /uploadStudentDocuments/:id`](#put-uploadstudentdocumentsid)).

```bash
curl -X POST http://localhost:5000/api/v1/bulkUploadStudents \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -F "file=@./students_bulk_upload_template.xlsx"
```

### What happens

**All or nothing:** if any row has an error, nothing is saved and every error is returned with its Excel row number.

1. **Every row is checked first:** field rules (as `/saveStudentDetails`), class / section names, the same `st_addhar_no` twice in the file, a student with that Aadhaar already in the school, state / district / city, and room in each section (rows past the free places of a section with `max_strength` are reported).
2. **Passwords** for the new logins are generated and hashed in parallel on worker threads (this is most of the time: roughly 0.15 s per login, so ~30 s for 100 new families).
3. **One transaction, in file order:** each row goes through the `/saveStudentDetails` logic: registration number, family lookup (an existing family is linked, a sibling earlier in the file is linked), parent login for new families, student login. If a row fails here (e.g. its father's Aadhaar belongs to one family and its mother's to another), the whole file is rolled back.
4. **Emails are sent after the response**, in the background: the parent and student login details go to each row's `email_id`. A sent email sets that login's `isemailsent` to `1`. If an email fails, the login keeps `isemailsent = 0` and the failure is logged; use [`POST /resendLoginDetails`](#post-resendlogindetails) to send new details. Passwords are **not** returned in this response.

**201 Created**

```json
{
  "success": true,
  "message": "3 students uploaded successfully. Login details are being emailed.",
  "data": {
    "inserted_count": 3,
    "new_parent_logins": 2,
    "student_logins": 3,
    "emails": "Login details are being emailed in the background. Check isemailsent, or use POST /resendLoginDetails.",
    "students": [
      { "row": 2, "id": 11, "st_registration_no": "HPS001ST0001", "first_name": "Ravi", "current_class": "5-A-1", "roll_no": 1, "parent_id": 8, "parent_user_id": "HPS001PA0001", "is_new_parent": true, "student_user_id": "HPS001ST0001" },
      { "row": 3, "id": 12, "st_registration_no": "HPS001ST0002", "first_name": "Sita", "current_class": "5-A-2", "roll_no": 2, "parent_id": 8, "parent_user_id": "HPS001PA0001", "is_new_parent": false, "student_user_id": "HPS001ST0002" },
      { "row": 4, "id": 13, "st_registration_no": "HPS001ST0003", "first_name": "Ram", "current_class": "5-A-3", "roll_no": 3, "parent_id": 9, "parent_user_id": "HPS001PA0002", "is_new_parent": true, "student_user_id": "HPS001ST0003" }
    ]
  }
}
```

**Example 400** (nothing saved):

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [
    { "field": "row 3.st_dob", "message": "st_dob must be a date in YYYY-MM-DD format" },
    { "field": "row 3.gender", "message": "gender must be one of: Male, Female, Other" },
    { "field": "row 4.city_id", "message": "city_id does not exist" },
    { "field": "row 4.section_name", "message": "section_name is required: class 5 has sections A, B" },
    { "field": "row 5.st_addhar_no", "message": "A student with this Aadhaar number already exists in this school" }
  ]
}
```

**Errors**

| Status | When | `message` |
|---|---|---|
| 400 | No file, not an `.xlsx`, header row changed, no data rows, more than `MAX_STUDENT_BULK_ROWS` rows | `Validation failed` (`file`) |
| 400 | One or more rows invalid | `Validation failed` (`row N.<field>`) |
| 403 | Role not allowed, or the header school isn't the user's own | `You do not have permission to perform this action` / `You can only access students of your own school` |
| 409 | A row's father's Aadhaar belongs to one family and mother's to another | `Row N: Father and mother Aadhaar numbers belong to different families. Nothing was saved from this file` |

---

## POST /resendLoginDetails

Generates a **new password** for a parent, student or staff login of the school and emails it to the login's email (for students, the parent's email). Use it when a login email didn't arrive (e.g. after a bulk upload) or a family lost the password.

**Auth:** Bearer token. **Roles:** `superAdmin` (any school), or `admin`, `principal`, `classTeacher` (own school only). `parent` and `student` logins of the header school can be reset by any of these. Staff logins (`HPS001SF0001`) can be reset only by a caller who may manage that role: `admin` resets any staff login, and `principal` resets only `teacher` and `classTeacher` logins. Your own login can't be reset here. Anything else returns 404.

**Headers:** `Authorization`, `school_id`, `school_code`. **Body:** JSON.

| Field | Rules |
|---|---|
| `user_id` | The login's user ID, e.g. `HPS001PA0001` (parent) or `HPS001ST0001` (student) |

```bash
curl -X POST http://localhost:5000/api/v1/resendLoginDetails \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"user_id": "HPS001ST0001"}'
```

What happens: a new 10-character password is stored (bcrypt), `ischangepassword` is set to `false` (must be changed at next login) and `isemailsent` to `0` until the email is sent. The old password and every existing session of that login stop working.

**200 OK**

```json
{
  "success": true,
  "message": "New login details for HPS001ST0001 were emailed to parent@example.com.",
  "data": { "user_id": "HPS001ST0001", "role_name": "student", "emailid": "parent@example.com", "email_sent": true }
}
```

If the email can't be sent, `email_sent` is `false` and `temporary_password` holds the new password so staff can pass it on.

| Status | When | `message` |
|---|---|---|
| 400 | `user_id` missing, or the body isn't JSON | `Validation failed` |
| 404 | No parent / student login with that `user_id` in the school | `No parent or student login "<user_id>" in this school` |

---

## PUT /uploadStudentDocuments/:id

Uploads the student's Aadhaar copy and / or photo. Done **after login by the parent or the student**, not by school staff at registration. Send one file or both; a sent file replaces the stored one.

**Auth:** Bearer token. **Roles:**

| Role | May upload for |
|---|---|
| `parent` | Their own children only: students whose `parent_id` belongs to the logged-in parent |
| `student` | Only themselves: the login whose `user_id` equals the student's `st_registration_no`, in the same school |
| `superAdmin` | Any student |

Any other student (another family's child, another school) returns **404**, so student ids of other families aren't revealed. Staff roles (`admin`, `principal`, ...) get **403**. Parents must have changed their generated password first (`403 PASSWORD_CHANGE_REQUIRED`).

**Headers:** `Authorization: Bearer <token>` only (no `school_id` / `school_code`: the school comes from the login).

**Path:** `id` = `mst_student.id`.

**Body:** `multipart/form-data`. At least one file.

| Field | Type | Rules |
|---|---|---|
| `st_addhar` | file | Copy of the student's Aadhaar: PNG, JPG/JPEG or PDF, max 2 MB (`MAX_STUDENT_FILE_SIZE_MB`) |
| `st_photo` | file | Student photo: PNG or JPG/JPEG, max 2 MB (`MAX_STUDENT_FILE_SIZE_MB`) |

The file type is checked from the file's content, not its name or the client's content type.

### What happens

1. **Access.** The student must exist and be one the user may upload for (see the table above).
2. **Files.** Saved to `uploads/student-aadhaar/<uuid>.<png|jpg|pdf>` and `uploads/student-photos/<uuid>.<png|jpg>`. These files are **private**: they are not served under `/uploads`.
3. **Save.** `st_addhar_path` / `st_photo_path` are set to the new keys and `updated_by` to the logged-in user's `id`, in one transaction. If saving fails, the new files are deleted.
4. **Old files.** A replaced file is deleted only after the change is saved.

**Example**

```bash
curl -X PUT http://localhost:5000/api/v1/uploadStudentDocuments/1 \
  -H "Authorization: Bearer <parent token>" \
  -F "st_addhar=@./aadhaar.pdf" \
  -F "st_photo=@./photo.png"
```

In Postman: method **PUT**, Body → **form-data**, `st_addhar` / `st_photo` as type **File**.

**200 OK**

```json
{
  "success": true,
  "message": "Documents uploaded successfully",
  "data": {
    "student": {
      "id": 1,
      "st_registration_no": "HPS001ST0001",
      "st_addhar_path": "student-aadhaar/f3c4fb93-1e9d-4892-a3c3-54b671609152.pdf",
      "st_photo_path": "student-photos/4f35cdc1-7b9b-48f2-9ecb-e04f53896974.png",
      "parent": { "parent_id": 1, "father_name": "K. Suresh", "...": "..." },
      "updated_by": 3,
      "updated_on": "2026-12-01T10:15:00.000Z",
      "...": "all other student fields, as in /saveStudentDetails"
    },
    "uploaded": ["st_addhar", "st_photo"]
  }
}
```

**Errors**

| Status | When | `message` |
|---|---|---|
| 400 | No file sent | `Validation failed`: `{ "field": "files", "message": "Send st_addhar and / or st_photo" }` |
| 400 | Invalid `id` or file (see below) | `Validation failed` |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | Role isn't `parent`, `student` or `superAdmin` | `You do not have permission to perform this action` |
| 403 | Parent hasn't changed the generated password yet | `You must change your password before continuing` |
| 404 | Student doesn't exist, or isn't the user's child / own record | `Student <id> not found` |

File error messages:

| Problem | `message` |
|---|---|
| Wrong type, or a renamed file | `st_addhar must be a PNG, JPG/JPEG, PDF file` / `st_photo must be a PNG, JPG/JPEG file` |
| Larger than 2 MB | `File is too large (max 2 MB)` |
| A file field other than `st_addhar` / `st_photo`, or more than one file per field | `Too many files` or `Unexpected file field "<name>". Allowed: st_addhar, st_photo (one each)` |

---

## GET /getStudentDetails

Lists the students of one school, one page at a time, newest first.

**Auth:** Bearer token. **Roles:** `superAdmin` (any school), or `admin`, `principal`, `classTeacher`, `teacher` (own school only).

**Headers**

| Header | Required | Rules |
|---|---|---|
| `Authorization` | Yes | `Bearer <token>` |
| `school_id` | Yes | Must equal the logged-in user's `school_id` |
| `school_code` | Yes | Must be the code of that school (case-insensitive) |

**Query parameters** (all optional)

| Parameter | Default | Rules |
|---|---|---|
| `page` | `1` | Positive whole number |
| `limit` | `20` | Positive whole number, at most `100` |
| `search` | none | Up to 100 characters. Partial, case-insensitive match on the student's `first_name` or `st_registration_no`, or the parent's `father_name`, `mother_name` or `father_ph_no` |
| `class_id` | none | Students whose **current** class (current academic year) is this class |
| `section_id` | none | Students whose current section is this section |
| `status` | none | `Active` or `Inactive` (case-insensitive). If not sent, both are returned |

Empty values (`?search=`) are treated as not sent.

**Example**

```bash
curl "http://localhost:5000/api/v1/getStudentDetails?page=1&limit=20&class_id=7&section_id=12&search=ravi" \
  -H "Authorization: Bearer <admin / principal / classTeacher / teacher token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001"
```

In Postman: put `page`, `limit` and the filters under **Params**, and `school_id` and `school_code` under **Headers**.

**200 OK**

```json
{
  "success": true,
  "message": "Students fetched successfully",
  "data": {
    "students": [
      {
        "id": 1,
        "st_registration_no": "HPS001ST0001",
        "school_id": 1,
        "school_code": "HPS001",
        "first_name": "Ravi",
        "st_dob": "2015-06-10",
        "gender": "Male",
        "blood_group": "B+",
        "parent_id": 1,
        "st_addhar_no": "XXXXXXXX0124",
        "nationality": "Indian",
        "religion": "Hindu",
        "caste": "BC-A",
        "state_id": 2,
        "district_id": 19,
        "city_id": 147,
        "pin_code": "520010",
        "admission_date": "2026-06-01",
        "join_class_id": 7,
        "current_class": { "academic_year_id": 1, "year_name": "2026-27", "class_id": 7, "class_name": "5", "section_id": 12, "section_name": "A", "roll_no": 31, "display": "5-A-31", "status": "Studying" },
        "st_addhar_path": "student-aadhaar/f3c4fb93-1e9d-4892-a3c3-54b671609152.pdf",
        "st_photo_path": "student-photos/4f35cdc1-7b9b-48f2-9ecb-e04f53896974.png",
        "status": "Active",
        "created_by": 2,
        "state_name": "Andhra Pradesh",
        "district_name": "NTR",
        "city_name": "Vijayawada",
        "created_on": "2026-11-28T09:45:03.000Z",
        "updated_on": "2026-11-28T09:45:03.000Z",
        "parent": {
          "parent_id": 1,
          "school_id": 1,
          "father_name": "K. Suresh",
          "mother_name": "Lakshmi",
          "father_ph_no": "9876543210",
          "mother_ph_no": "9876543211",
          "father_aadhar_no": "XXXXXXXX1238",
          "mother_aadhar_no": "XXXXXXXX2341",
          "address": "12 MG Road, Vijayawada",
          "emailid": "parent@example.com",
          "created_on": "2026-11-28T09:45:03.000Z",
          "updated_on": "2026-11-28T09:45:03.000Z"
        }
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total_records": 1,
      "total_pages": 1
    }
  }
}
```

Each student is joined with its `mst_parent` row (`parent_id`), returned as the nested `parent` object (same shape as `GET /getParentDetails`). Siblings show the same `parent`. Aadhaar numbers are masked.

- Each student has the same fields as the [`/saveStudentDetails`](#post-savestudentdetails) response, plus `state_name`, `district_name`, `city_name`, `created_on` and `updated_on`.
- Aadhaar numbers are always masked (only the last 4 digits are shown).
- `st_addhar_path` and `st_photo_path` are storage keys. The files are private and can't be opened by URL.
- Students are sorted by `created_on`, newest first.

**No matching students:** status 200 with `message` `No students found`, an empty `students` array and `total_records: 0`, `total_pages: 0`. A `page` past the last page also returns an empty `students` array, with the real `total_records` and `total_pages`.

**Errors**

| Status | When | `message` |
|---|---|---|
| 400 | Missing headers, or invalid `page` / `limit` / `status` | `Validation failed` (see below) |
| 400 | `school_id` and `school_code` don't belong to the same school | `Validation failed` (`headers.school_code`) |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | User's role isn't `superAdmin`, `admin`, `principal`, `classTeacher` or `teacher` (e.g. `parent`) | `You do not have permission to perform this action` |
| 403 | `school_id` header isn't the user's own school (not checked for `superAdmin`) | `You can only access students of your own school` |
| 403 | The school is inactive | `This school is inactive` |
| 403 | User must change their password first | `You must change your password before continuing` |

Example 400 response:

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [
    { "field": "headers.school_id", "message": "school_id header is required" },
    { "field": "headers.school_code", "message": "school_code header is required" },
    { "field": "page", "message": "page must be a positive whole number" },
    { "field": "limit", "message": "limit must be at most 100" }
  ]
}
```

---

## GET /getParentDetails

Finds a family (`mst_parent`) of one school by Aadhaar number. The number is matched against **both** the father's and the mother's Aadhaar, so either parent's number finds the family. Useful before [`/saveStudentDetails`](#post-savestudentdetails) to see whether a sibling is already registered.

**Auth:** Bearer token. **Roles:** `superAdmin` (any school), or `admin`, `principal`, `classTeacher` (own school only).

**Headers**

| Header | Required | Rules |
|---|---|---|
| `Authorization` | Yes | `Bearer <token>` |
| `school_id` | Yes | Must equal the logged-in user's `school_id` |
| `school_code` | Yes | Must be the code of that school (case-insensitive) |

**Query parameters**

| Parameter | Required | Rules |
|---|---|---|
| `aadhar_no` | Yes | Aadhaar number: 12 digits, not starting with 0 or 1, valid check digit. Spaces and dashes are ignored. Matched against `father_aadhar_no` **or** `mother_aadhar_no` |

**Example**

```bash
curl "http://localhost:5000/api/v1/getParentDetails?aadhar_no=345678901238" \
  -H "Authorization: Bearer <admin / principal / classTeacher token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001"
```

**Response 200**

```json
{
  "success": true,
  "message": "Parent details fetched successfully",
  "data": {
    "parents": [
      {
        "parent_id": 1,
        "school_id": 1,
        "matched_on": "father_aadhar_no",
        "father_name": "K. Suresh",
        "mother_name": "Lakshmi",
        "father_ph_no": "9876543210",
        "mother_ph_no": "9876543211",
        "father_aadhar_no": "XXXXXXXX1238",
        "mother_aadhar_no": "XXXXXXXX2341",
        "address": "12-3-45, MG Road, Vijayawada",
        "emailid": "parent@example.com",
        "created_on": "2026-06-01T05:30:00.000Z",
        "updated_on": "2026-06-01T05:30:00.000Z"
      }
    ]
  }
}
```

- `matched_on` says which number matched: `father_aadhar_no` or `mother_aadhar_no`.
- Aadhaar numbers are returned masked (only the last 4 digits).
- `parents` is a list. Because each father's and each mother's Aadhaar is unique in a school, it normally holds 0 or 1 family.
- **No match:** status 200, message `No parent found with this Aadhaar number`, `parents` = `[]`.

**Errors**

| Status | When | `message` |
|---|---|---|
| 400 | `aadhar_no` missing or invalid, or headers invalid | `Validation failed` (with `errors`) |
| 401 | No token, or invalid / expired token | `Authorization token missing` / `Invalid token` |
| 403 | Header school is not the user's own | `You can only access parents of your own school` |
| 403 | Role not allowed | `You do not have permission to perform this action` |

---

## PUT /updateStudentDetails/:id

Edits a student. **Only the fields and files you send are changed**; everything else stays as it is.

**Auth:** Bearer token. **Roles:** `superAdmin` (any school), or `admin`, `principal`, `classTeacher` (own school only).

**Headers:** the same as [`/saveStudentDetails`](#post-savestudentdetails): `Authorization`, `school_id`, `school_code`. The student must belong to that school.

**Path parameter**

| Parameter | Rules |
|---|---|
| `id` | The student's `id` (from `/saveStudentDetails` or `/getStudentDetails`). Positive whole number |

**Body:** `multipart/form-data` (needed when sending files) or `application/json` (text fields only).

Every field from [`/saveStudentDetails`](#post-savestudentdetails) can be sent, with the same rules, and all are optional. These can also be sent:

| Field | Rules |
|---|---|
| `status` | `Active` or `Inactive` (case-insensitive). The parent login follows it (see below) |
| `st_addhar` | File, optional. Replaces the stored Aadhaar copy (PNG, JPG/JPEG or PDF, max 2 MB) |
| `st_photo` | File, optional. Replaces the stored photo (PNG or JPG/JPEG, max 2 MB) |

- Empty values (`first_name=` in a form) are treated as **not sent**, so a form can leave a field blank to keep the stored value. A field can't be cleared, because every stored field is mandatory.
- `school_id`, `school_code` and `st_registration_no` can't be changed. `id`, `created_by` and unknown fields are ignored.
- **Class and section are not changed here:** use [`/changeStudentSection`](#put-changestudentsectionstudent_id), [`/assignStudentsClass`](#post-assignstudentsclass) (with `correct_existing` for a wrong class) or [`/promoteStudents`](#post-promotestudents).
- At least one field or file must be sent.

### What happens

1. **Checks.** The token's school must match the headers (any school for `superAdmin`). The student must exist in that school.
2. **Rules on the edited record.** Sent values are merged with the stored ones, and the cross-field rules are checked only for what this edit touches:
   - If `st_dob` or `admission_date` changes: the student must be 2–25 years old, `admission_date` must not be in the future, and it must be after `st_dob`.
   - If any Aadhaar number changes: the student's, father's and mother's numbers must all differ, `st_addhar_no` must not belong to another student of the school, and `father_addhar_no` / `mother_addhar_no` must not belong to another family of the school (**409**).
   - If `state_id`, `district_id` or `city_id` changes: the three must still belong together. When moving to another district, send the new `city_id` too.
3. **Files.** A sent file is stored under a new key. The old file is deleted only after the change is saved.
4. **Save.** The student row is updated in one transaction, with `updated_by` set to the logged-in user's `id` and `updated_on` set to now. `father_*` / `mother_*`, `address` and `email_id` are saved on the student's `mst_parent` row, which siblings share, so the change shows for all of them.
5. **Parent login.** The parent's `mst_users` row (`mst_parent.user_id`) is updated in the same transaction:
   - If `father_name` or `email_id` changes, it gets the new `name` / `emailid`. The password is not changed and no email is sent.
   - If `status` changes, the login follows it:

     | Student `status` set to | Parent login (`mst_users.status`) |
     |---|---|
     | `Inactive` | `Active` → `InActive`, but only when none of the parent's other students is `Active`. The parent can no longer log in (`403 Your account is inactive. Please contact the administrator.`) |
     | `Active` | `InActive` → `Active`. The parent can log in again |

     A login on `Hold` is never changed by this, so a hold set on purpose stays until someone lifts it.
6. **Student login.** The student's `mst_users` row (`user_id` = `st_registration_no`, `student` role) is updated in the same transaction:
   - If `first_name` changes, it gets the new `name`.
   - If `email_id` changes, the student logins of **all** the parent's students get the new `emailid` (they use the parent's email).
   - If `status` changes to `Inactive` it goes `Active` → `InActive` (the student can no longer log in); back to `Active` it goes `InActive` → `Active`. A login on `Hold` is never changed.
7. **Class.** If `status` changes to `Inactive`, the student's row in the current academic year becomes `Left` (the roll number stays reserved); back to `Active` it becomes `Studying` again.

If sent values equal the stored ones, nothing is written and the response says `Nothing changed`.

**Example** (change PIN code and photo)

```bash
curl -X PUT http://localhost:5000/api/v1/updateStudentDetails/1 \
  -H "Authorization: Bearer <superAdmin / admin / principal / classTeacher token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -F "pin_code=520011" \
  -F "st_photo=@./new-photo.png"
```

**Example** (text fields only, JSON)

```bash
curl -X PUT http://localhost:5000/api/v1/updateStudentDetails/1 \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"father_name": "K. Suresh Babu", "email_id": "parent.new@example.com", "status": "Inactive"}'
```

In Postman: method **PUT**, Body → **form-data** (or **raw → JSON** without files). Add `school_id` and `school_code` under **Headers**.

**200 OK**

```json
{
  "success": true,
  "message": "Student updated successfully",
  "data": {
    "student": {
      "id": 1,
      "st_registration_no": "HPS001ST0001",
      "school_id": 1,
      "school_code": "HPS001",
      "first_name": "Ravi",
      "pin_code": "520011",
      "st_addhar_no": "XXXXXXXX0124",
      "st_photo_path": "student-photos/600599f7-e597-436d-b56f-6339b7f187a9.png",
      "status": "Active",
      "created_by": 2,
      "parent": {
        "parent_id": 1,
        "father_name": "K. Suresh Babu",
        "emailid": "parent.new@example.com",
        "...": "all other mst_parent fields, as in /saveStudentDetails"
      },
      "updated_by": 2,
      "updated_on": "2026-11-28T10:05:12.000Z",
      "...": "all other student fields, as in /saveStudentDetails"
    },
    "changed_fields": ["pin_code", "st_photo_path"]
  }
}
```

- `student` is the whole record after the edit, in the same shape as the `/saveStudentDetails` response plus `updated_by` and `updated_on`. Parent fields (`father_*`, `mother_*`, `address`, `email_id`) are returned with their new values in the nested `student.parent` object, under its column names (`father_ph_no`, `emailid`, ...). Aadhaar numbers are masked.
- `changed_fields` lists what actually changed. When it is empty, `message` is `Nothing changed`.

**Errors**

| Status | When | `message` |
|---|---|---|
| 400 | Invalid `id`, headers, field values or files | `Validation failed` (see below) |
| 400 | Nothing sent (or only empty values) | `Validation failed`: `{ "field": "body", "message": "Send at least one field or file to change" }` |
| 400 | The edit breaks a cross-field rule (dates, Aadhaar numbers, state / district / city) | `Validation failed` |
| 400 | `school_id` and `school_code` don't belong to the same school | `Validation failed` (`headers.school_code`) |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | User's role isn't `superAdmin`, `admin`, `principal` or `classTeacher` | `You do not have permission to perform this action` |
| 403 | `school_id` header isn't the user's own school (not checked for `superAdmin`) | `You can only access students of your own school` |
| 403 | The school is inactive | `This school is inactive` |
| 403 | User must change their password first | `You must change your password before continuing` |
| 404 | No student with that `id` in the header school | `Student 999 not found in this school` |
| 409 | The new `st_addhar_no` belongs to another student of the school | `Student already exists` |

Example 400 response:

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [
    { "field": "gender", "message": "gender must be one of: Male, Female, Other" },
    { "field": "pin_code", "message": "pin_code must be a valid 6-digit PIN code" },
    { "field": "status", "message": "status must be one of: Active, Inactive" }
  ]
}
```

---

## Classes and sections

A school's classes (`mst_schl_classes`) and the sections of each class (`mst_schl_class_sections`).

All nine endpoints:

- **Auth:** Bearer token. **Roles:** `superAdmin` (any school), or `admin`, `principal` (own school only). Reading (`GET /getClasses`, `GET /getSections`) is also open to `classTeacher` and `teacher` (forms such as admission need the lists).
- **Headers:** `Authorization`, `school_id`, `school_code`, the same as [`/saveStudentDetails`](#post-savestudentdetails).
- **Body:** `application/json`.
- **Delete is a soft delete:** the row's `status` becomes `InActive`; nothing is removed. Inactive classes and sections are no longer listed and can't be updated or deleted again (404).
- **Names are unique among Active rows**, ignoring case: a school can't have two Active classes named `LKG` / `lkg`, and a class can't have two Active sections named `A`. A deleted name can be created again.
- Names may contain letters, digits, spaces and `. ( ) -`. Extra spaces are removed (`"  Class   2 "` → `Class 2`). Class names are up to 50 characters, section names up to 20.

**Columns returned** for every class / section:

| Column | Meaning |
|---|---|
| `class_id` / `section_id` | Generated id |
| `school_id` (class) / `class_id` (section) | Owner. Sections also return `class_name` |
| `class_name` / `section_name` | |
| `class_order` (class) | Position in the school: LKG = 1, UKG = 2, ... New classes go last, in the order sent. [Promotion](#post-promotestudents) moves students to the next class in this order. Change it with [`PUT /reorderClasses`](#put-reorderclasses) |
| `max_strength` (section) | Most `Studying` students the section takes in a year; `null` = no limit |
| `status` | `Active` or `InActive` |
| `created_on`, `modified_on` | When it was created / last changed (UTC) |
| `created_at`, `modified_at` | Who created / last changed it: `mst_users.id`. `modified_at` is `null` until the first change |

### POST /createClasses

Creates one class, or several in one request. Either all are created or none are.

| Field | Type | Rules |
|---|---|---|
| `class_name` | string | One class. Send this **or** `class_names` |
| `class_names` | string[] | Up to 50 classes. No name twice in the list |

```bash
curl -X POST http://localhost:5000/api/v1/createClasses \
  -H "Authorization: Bearer <admin / principal / superAdmin token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"class_names": ["LKG", "UKG", "1"]}'
```

**201 Created**: `data` is the list of created classes (always a list, even for one).

```json
{
  "success": true,
  "message": "3 classes created",
  "data": [
    {
      "class_id": 1,
      "school_id": 1,
      "class_name": "LKG",
      "status": "Active",
      "created_on": "2026-11-29T11:10:14.000Z",
      "modified_on": "2026-11-29T11:10:14.000Z",
      "created_at": 2,
      "modified_at": null
    }
  ]
}
```

With `class_name`, `message` is `Class created`.

**409** when a name already belongs to an Active class. Every clashing name is listed, by its position in `class_names`:

```json
{
  "success": false,
  "message": "Class already exists",
  "errors": [
    { "field": "class_names.0", "message": "Class \"lkg\" already exists in this school" },
    { "field": "class_names.2", "message": "Class \"ukg\" already exists in this school" }
  ]
}
```

### GET /getClasses

Lists the **Active** classes of the header school in `class_order`. No body or query parameters.

```bash
curl http://localhost:5000/api/v1/getClasses \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001"
```

**200 OK**: `data` is a list of classes. With no classes, `data` is `[]` and `message` is `No classes found`.

### PUT /reorderClasses

Sets the order of the school's classes. List **every** Active class exactly once, first = lowest.

| Field | Type | Rules |
|---|---|---|
| `class_ids` | number[] | Required. All Active classes of the school, each once |

```bash
curl -X PUT http://localhost:5000/api/v1/reorderClasses \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"class_ids": [1, 2, 3, 4, 5]}'
```

**200 OK**: `data` is the classes in their new order. **400** when a class is missing, listed twice, or not an Active class of the school.

### PUT /updateClass/:class_id

Renames a class. **Only `class_name` can be changed**; any other field sent (`status`, `school_id`…) is ignored.

| Field | Type | Rules |
|---|---|---|
| `class_name` | string | Required. Must not be the name of another Active class of the school |

```bash
curl -X PUT http://localhost:5000/api/v1/updateClass/3 \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"class_name": "Class 1"}'
```

**200 OK**: `data` is the class after the change, with `modified_on` / `modified_at` updated. If the name is the same as before, nothing is written and `message` is `Nothing changed`.

### DELETE /deleteClass/:class_id

Sets the class **and all its Active sections** to `InActive`, in one transaction. No body. Refused (**409** `Class 5 has 30 studying student(s). Move or promote them before deleting the class`) while students study in it.

```bash
curl -X DELETE http://localhost:5000/api/v1/deleteClass/3 \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001"
```

**200 OK**

```json
{
  "success": true,
  "message": "Class deleted (set to InActive)",
  "data": {
    "class": { "class_id": 3, "class_name": "Class 1", "status": "InActive", "...": "..." },
    "sections_deactivated": 2
  }
}
```

### POST /createSections

Adds one section, or several, to an Active class of the header school.

| Field | Type | Rules |
|---|---|---|
| `class_id` | number | Required. An Active class of the school |
| `section_name` | string | One section. Send this **or** `section_names` |
| `section_names` | string[] | Up to 50 sections. No name twice in the list |
| `max_strength` | number | Optional, 1–500: applies to every section created. Leave out for no limit |

```bash
curl -X POST http://localhost:5000/api/v1/createSections \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"class_id": 1, "section_names": ["A", "B", "C"]}'
```

**201 Created**: `data` is the list of created sections.

```json
{
  "success": true,
  "message": "3 sections created",
  "data": [
    {
      "section_id": 1,
      "class_id": 1,
      "class_name": "LKG",
      "section_name": "A",
      "max_strength": null,
      "status": "Active",
      "created_on": "2026-11-29T11:10:14.000Z",
      "modified_on": "2026-11-29T11:10:14.000Z",
      "created_at": 2,
      "modified_at": null
    }
  ]
}
```

**409** `Section already exists` when a name already belongs to an Active section of that class, listed the same way as for classes. **404** `Class <id> not found` when the class doesn't exist, is InActive, or belongs to another school.

### GET /getSections

Lists **Active** sections of Active classes of the header school, ordered by class, then by creation.

| Query parameter | Required | Rules |
|---|---|---|
| `class_id` | No | Only this class's sections. Without it, every Active section of the school is listed |

```bash
curl "http://localhost:5000/api/v1/getSections?class_id=1" \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001"
```

**200 OK**: `data` is a list of sections, each with its `class_name`. With none, `data` is `[]` and `message` is `No sections found`. **404** `Class <id> not found` for an unknown or InActive `class_id`.

### PUT /updateSection/:section_id

Renames a section and / or changes its `max_strength`. Send at least one.

| Field | Type | Rules |
|---|---|---|
| `section_name` | string | Must not be the name of another Active section of the same class |
| `max_strength` | number or `null` | 1–500, not lower than the students studying in it now; `null` removes the limit |

```bash
curl -X PUT http://localhost:5000/api/v1/updateSection/3 \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"section_name": "D"}'
```

**200 OK**: `data` is the section after the change, or `Nothing changed` if nothing differs.

### DELETE /deleteSection/:section_id

Sets the section to `InActive`. No body. Refused (**409**) while students study in it.

```bash
curl -X DELETE http://localhost:5000/api/v1/deleteSection/3 \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001"
```

**200 OK**: `message` is `Section deleted (set to InActive)` and `data.section` is the section with `status: "InActive"`.

### Errors (all nine)

| Status | When | `message` |
|---|---|---|
| 400 | Missing headers, bad `class_id` / `section_id`, or invalid names | `Validation failed` (see below) |
| 400 | `school_id` and `school_code` don't belong to the same school | `Validation failed` (`headers.school_code`) |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | Role isn't `superAdmin`, `admin` or `principal` | `You do not have permission to perform this action` |
| 403 | `school_id` header isn't the user's own school (not checked for `superAdmin`) | `You can only manage classes of your own school` |
| 403 | The school is inactive | `This school is inactive` |
| 403 | User must change their password first | `You must change your password before continuing` |
| 404 | The class / section doesn't exist, is InActive, or belongs to another school | `Class 3 not found` / `Section 3 not found` |
| 409 | The name is already used by an Active class (school) or section (class) | `Class already exists` / `Section already exists` |
| 409 | Deleting a class / section that has studying students | `Class 5 has 30 studying student(s). ...` |

Example 400 response:

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [
    { "field": "class_names.2", "message": "class_names may contain only letters, digits, spaces and . ( ) -" },
    { "field": "class_name", "message": "Send either class_name or class_names, not both" },
    { "field": "class_names.1", "message": "\"4\" is listed more than once" }
  ]
}
```

---

## Academic years

Each school has its own school years (`mst_academic_years`), e.g. `2026-27` from 2026-04-01 to 2027-03-31. **Exactly one year per school is current.** New admissions, class lists, section moves and roll numbers use the current year unless another `academic_year_id` is sent.

- A new school gets a current year automatically when it is registered: April to March containing today. `npm run migrate` did the same for existing schools. Change the name or dates with `PUT /updateAcademicYear/:id`.
- Years of a school can't overlap and their names are unique in the school. A year is 28–400 days long.
- **Auth:** Bearer token. Create / update / set current: `superAdmin` (any school), `admin`, `principal`. `GET /getAcademicYears`: also `classTeacher`, `teacher`.
- **Headers:** `Authorization`, `school_id`, `school_code`. **Body:** `application/json`.

**Columns returned:** `academic_year_id`, `school_id`, `year_name`, `start_date`, `end_date`, `is_current`, `status`, `created_on`, `modified_on`, `created_at`, `modified_at` (`created_at` = `0` for years created by `npm run migrate`).

### POST /createAcademicYear

| Field | Type | Rules |
|---|---|---|
| `year_name` | string | Required. 4–20 characters: letters, digits, spaces, `/` and `-`, e.g. `2027-28` |
| `start_date` | string | Required. `YYYY-MM-DD` |
| `end_date` | string | Required. `YYYY-MM-DD`, after `start_date` |
| `is_current` | boolean | Optional, default `false`. `true` makes it the current year straight away (see `setCurrentAcademicYear`). The school's first year always becomes current |

```bash
curl -X POST http://localhost:5000/api/v1/createAcademicYear \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"year_name": "2027-28", "start_date": "2027-04-01", "end_date": "2028-03-31"}'
```

**201 Created**: `data` is the new year. **409** `Academic year already exists` (same name) or `Dates overlap another academic year`.

### GET /getAcademicYears

The school's years, latest first.

### PUT /updateAcademicYear/:academic_year_id

Changes `year_name`, `start_date` and / or `end_date` (at least one). The dates are checked together with the stored ones. `Nothing changed` when the values are the same.

### PUT /setCurrentAcademicYear/:academic_year_id

Makes the year the current one (the previous current year stops being current). Every student's `current_class` is refreshed from the new year: students without a class in it show `current_class: null` until they are promoted or placed. No body.

Typical end of year: create the next year → [`/promoteStudents`](#post-promotestudents) for each class → `setCurrentAcademicYear` → [`/generateRollNumbers`](#post-generaterollnumbers) for each section.

---

## Students in classes and sections

Where each student studies in each school year is stored in `trn_student_class`: one row per student per year with `class_id`, `section_id` (`null` when the class has no sections), `roll_no` and `status`:

| `status` | Meaning |
|---|---|
| `Studying` | In this class this year |
| `Promoted` / `Detained` | Year over; moved up / repeats the class (a row exists for the next year) |
| `Left` | Left the school. Set when the student is made `Inactive` (`/updateStudentDetails`) or marked left at promotion |

Past years stay as the student's history. A copy of the current year's class / section is kept on `mst_student` (`current_class_id`, `current_section_id`) so student lists can filter by class quickly.

**Rules, on every endpoint below**

- Class, section, year and students must belong to the header school.
- **Sections:** when the class has Active sections, `section_id` is required and must be one of them; when it has none, `section_id` must not be sent.
- A section with `max_strength` takes at most that many `Studying` students (**409** `Section 5-A is full`).
- Classes and sections that still have `Studying` students can't be deleted (**409**).
- Every write locks the school row (like student saves), so concurrent requests can't hand out the same roll number or overfill a section.

**Roll numbers** count separately per year, class and section (`5-A` has 1..n, `5-B` starts again at 1; a class without sections is numbered as a whole). The database refuses duplicates (`uq_trn_student_class_roll`). Responses also give `display`, e.g. `5-A-12` (`5-12` without sections, `5-A` before a number is given).

- New admission / placement / move into a section: the next number = the highest number in the section + 1.
- A student who **left** keeps their number for the year, so it is never given to anyone else that year.
- A student **moved** out of a section frees their number. A gap in the middle stays a gap; if it was the highest number, the next admission gets it.
- Promotion: the new year's rows start without numbers; number them with `/generateRollNumbers`.

**Auth:** Bearer token. Writes: `superAdmin`, `admin`, `principal`. `GET /getClassStudents`: also `classTeacher`, `teacher`. `GET /getStudentClassHistory`: staff, plus `parent` (own children) and `student` (self). **Headers:** `Authorization`, `school_id`, `school_code`. **Body:** `application/json`.

### POST /assignStudentsClass

Places students in a class / section for a year. All or nothing.

| Field | Type | Rules |
|---|---|---|
| `class_id` | number | Required |
| `section_id` | number | Required when the class has sections |
| `student_ids` | number[] | Required. 1–200 ids (`mst_student.id`), no repeats. Active students of the school |
| `academic_year_id` | number | Optional, default the current year |
| `correct_existing` | boolean | Optional, default `false`. See below |

For each student:

- **No class that year:** placed, with the next roll numbers in the order the ids were sent. A student without `join_class_id` (saved before classes were linked) gets this class as `join_class_id`.
- **Already in this class without a section:** put in the section (new roll number).
- **Already exactly there:** left as is (`already_there`).
- **In another class / section:** 400, unless `correct_existing: true`, which moves them here as a **data correction** (e.g. the wrong class was picked at admission). This is not logged as a section move: use `/changeStudentSection` for real mid-year moves.

```bash
curl -X POST http://localhost:5000/api/v1/assignStudentsClass \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"class_id": 7, "section_id": 12, "student_ids": [4, 9, 10]}'
```

**200 OK**: `data.placed`, `data.section_assigned` and `data.already_there` list `{student_id, st_registration_no, first_name, roll_no, display}`.

### PUT /changeStudentSection/:student_id

Moves a student to **another section of the same class** in the current year, with a reason. The student gets the next roll number of the new section. The move is logged in `trn_student_section_change` (rows are only ever added).

| Field | Type | Rules |
|---|---|---|
| `to_section_id` | number | Required. Another Active section of the student's class, with room |
| `reason_code` | string | Required. `PARENT_REQUEST`, `BALANCE_STRENGTH`, `DISCIPLINE`, `MEDIUM_CHANGE`, `ACADEMIC` or `OTHER` (case-insensitive) |
| `remarks` | string | 5–500 characters. Required when `reason_code` is `OTHER` |
| `effective_date` | string | Optional `YYYY-MM-DD`, default today. Not in the future and within the current year |

```bash
curl -X PUT http://localhost:5000/api/v1/changeStudentSection/4 \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"to_section_id": 13, "reason_code": "PARENT_REQUEST", "remarks": "Sibling in 5-B, same pickup"}'
```

**200 OK**

```json
{
  "success": true,
  "message": "Student moved from 5-A-12 to 5-B-41",
  "data": {
    "change_id": 1,
    "student": { "id": 4, "st_registration_no": "HPS001ST0001", "first_name": "Ravi" },
    "academic_year": { "academic_year_id": 1, "year_name": "2026-27", "start_date": "2026-04-01", "end_date": "2027-03-31", "is_current": true },
    "class": { "class_id": 7, "class_name": "5" },
    "from": { "section_id": 12, "section_name": "A", "roll_no": 12, "display": "5-A-12" },
    "to": { "section_id": 13, "section_name": "B", "roll_no": 41, "display": "5-B-41" },
    "reason_code": "PARENT_REQUEST",
    "remarks": "Sibling in 5-B, same pickup",
    "effective_date": "2026-09-15",
    "changed_by": 2,
    "changed_on": "2026-09-15T05:02:11.000Z"
  }
}
```

**409** when the student has no class / no section this year, has left, or the new section is full.

### GET /getClassStudents

A section (or a whole class) for a year, in roll-number order (students without a number last, by name).

| Query parameter | Required | Rules |
|---|---|---|
| `class_id` | Yes | |
| `section_id` | No | Without it, every section of the class |
| `academic_year_id` | No | Default the current year |
| `status` | No | `Studying`, `Promoted`, `Detained` or `Left` |

**200 OK**: `data` has `academic_year`, `class`, `section`, `total_students` and `students`: `{student_id, st_registration_no, first_name, gender, section_id, section_name, roll_no, display, status, student_status}`.

### GET /getStudentClassHistory/:student_id

The student's class in every year (latest first) and their section moves with reasons. Optional query `academic_year_id` limits both to one year. A parent may only ask for their own children and a student for themselves (otherwise **404**).

**200 OK**: `data.classes` is a list of `{academic_year_id, year_name, class_id, class_name, section_id, section_name, roll_no, display, status}`, and `data.section_changes` a list of `{change_id, year_name, class_name, from_section_name, from_roll_no, to_section_name, to_roll_no, reason_code, remarks, effective_date, changed_by, changed_on, ...ids}`.

### GET /getSectionChanges

All section moves of the school in a year, newest first. Query (all optional): `academic_year_id` (default current), `class_id`, `reason_code`, `page` (default 1), `limit` (default 20, max 100). Each item is a section change as above plus `student: {id, st_registration_no, first_name}`, with `pagination` as in `/getStudentDetails`.

### POST /generateRollNumbers

Numbers one section (or a class without sections) for a year.

| Field | Type | Rules |
|---|---|---|
| `class_id` | number | Required |
| `section_id` | number | Required when the class has sections |
| `academic_year_id` | number | Optional, default the current year |
| `order` | string | `alphabetical` (default: first name, then date of birth), `admission_date`, or `gender_then_alphabetical` (girls first) |
| `mode` | string | `fill_missing` (default): `Studying` students without a number get the next numbers, in `order`; nobody else changes. `renumber_all`: `Studying` students are numbered 1..n in `order`; students who left lose their number |
| `confirm` | boolean | Must be `true` for `renumber_all` (printed roll numbers change) |

```bash
curl -X POST http://localhost:5000/api/v1/generateRollNumbers \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"class_id": 7, "section_id": 12, "mode": "renumber_all", "confirm": true}'
```

**200 OK**: `data.changed_count` and `data.students`: `{student_id, st_registration_no, first_name, status, old_roll_no, new_roll_no, display}` in the new order.

### PUT /updateRollNo/:student_id

| Field | Type | Rules |
|---|---|---|
| `roll_no` | number | Required. 1–999 |
| `swap` | boolean | Optional, default `false`. When another student of the section has `roll_no`: `false` → **409** naming that student; `true` → the two numbers are swapped |
| `academic_year_id` | number | Optional, default the current year |

**200 OK**: `{student_id, old_roll_no, roll_no, display, changed, swapped_with}`.

### POST /promoteStudents

End of year for one class (or one section). Every `Studying` student of the class in the from-year gets one result:

- **promoted** (default): to `to_class_id`, or else the next class by `class_order` (see [`PUT /reorderClasses`](#put-reorderclasses)). Section: `to_section_id`, or else the section with the same name (`5-A` → `6-A`); required when the new class has sections and no section matches.
- **detained** (`detained_student_ids`): the same class and section name again.
- **left** (`left_student_ids`): leaves the school. The student becomes `Inactive` and their logins follow, as with `/updateStudentDetails`.

| Field | Type | Rules |
|---|---|---|
| `to_academic_year_id` | number | Required. A year that starts after the from-year |
| `class_id` | number | Required. The class being promoted |
| `section_id` | number | Optional: only this section |
| `from_academic_year_id` | number | Optional, default the current year |
| `to_class_id` | number | Optional. Required for the last class, or list its students as left |
| `to_section_id` | number | Optional. A section of the class promoted to |
| `detained_student_ids` | number[] | Optional |
| `left_student_ids` | number[] | Optional. Not also in `detained_student_ids` |

```bash
curl -X POST http://localhost:5000/api/v1/promoteStudents \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"to_academic_year_id": 2, "class_id": 7, "detained_student_ids": [10], "left_student_ids": [11]}'
```

**200 OK**

```json
{
  "success": true,
  "message": "28 promoted, 1 detained, 1 left",
  "data": {
    "from_academic_year": { "academic_year_id": 1, "year_name": "2026-27", "...": "..." },
    "to_academic_year": { "academic_year_id": 2, "year_name": "2027-28", "...": "..." },
    "class": { "class_id": 7, "class_name": "5" },
    "promoted_to_class": { "class_id": 8, "class_name": "6" },
    "promoted_count": 28,
    "detained_count": 1,
    "left_count": 1,
    "next_step": "Roll numbers for 2027-28 are empty: number each section with POST /generateRollNumbers",
    "students": [
      { "student_id": 4, "st_registration_no": "HPS001ST0001", "first_name": "Ravi", "result": "promoted", "from": "5-A", "to": "6-A" },
      { "student_id": 10, "st_registration_no": "HPS001ST0003", "first_name": "Ram", "result": "detained", "from": "5-A", "to": "5-A" },
      { "student_id": 11, "st_registration_no": "HPS001ST0004", "first_name": "Sita", "result": "left", "from": "5-A", "to": null }
    ]
  }
}
```

All or nothing. **400** when a listed student isn't studying in the class, a student already has a class in the new year, or a section can't be matched; **404** when nobody is studying in the class / section; **409** when a section of the new year is full.

### Errors (all endpoints in this section)

| Status | When | `message` |
|---|---|---|
| 400 | Missing / invalid fields; class, section or student not in the school; section rules | `Validation failed` |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | Role not allowed, or the header school isn't the user's own | `You do not have permission to perform this action` / `You can only manage students of your own school` |
| 404 | Student / class / section / year not found in the school | `Student 4 not found in this school`, ... |
| 409 | No current academic year | `This school has no current academic year. Create one with POST /createAcademicYear` |
| 409 | Section full, roll number taken (`/updateRollNo` without `swap`), student has no class / has left | as described above |

---

## Class teachers

Each class (or each section, when the class has sections) has **one class teacher per school year**. A teacher can be the class teacher of **any number of classes**: one, several, or none. Admin and principal manage it; every staff member can see it.

| Table | Holds |
|---|---|
| `trn_class_teachers` | One row per year + class + section: `staff_id`, who assigned it and when. Unique per (year, class, section) |
| `trn_class_teacher_changes` | Every change: `Assigned`, `Replaced`, `Removed` or `Copied`, old and new teacher, reason, who, when (rows are only ever added) |

**Rules**

- **The login role follows the register.** A teacher with at least one class in the *current* year has the `classTeacher` role; with none, `teacher`. The server switches it on every change and when the current year changes (`PUT /setCurrentAcademicYear`). `admin` and `principal` staff can't be class teachers.
- **No hard limit.** Above 2 classes the reply has a `warning` (e.g. `"Ravi Kumar is class teacher of 3 classes"`); the change is still saved.
- **One teacher per class / section.** Giving a class that already has a class teacher returns **409** unless the body has `"replace": true`.
- **Past years are read-only** (the year's `end_date` is before today). They can still be read and copied from.
- A staff member set to `Inactive`, or moved to `admin` / `principal`, loses their classes automatically (logged as `Removed`).
- `mst_staff.class_teacher_class_id` / `class_teacher_section_id` are kept equal to the teacher's first class this year, for older screens.
- A class teacher **enters marks only for their own classes** in the exam's year (see [Marks and results](#marks-and-results)).

**Auth:** Bearer token. `GET /getClassTeachers`: `admin`, `principal`, `classTeacher`, `teacher`, `accountant`. Everything else: `admin`, `principal`. `superAdmin` can do everything. **Headers:** `Authorization`, `school_id`, `school_code`. **Body:** `application/json`.

Every endpoint takes an optional `academic_year_id` (default: the current year). A class reference is `{ "class_id": 3, "section_id": 7 }`; `section_id` is required when the class has sections and must be left out when it has none.

### GET /getClassTeachers

`?academic_year_id=` (optional). Every active class / section of the year with its class teacher, and every teacher with their classes.

```json
{
  "academic_year": { "academic_year_id": 4, "year_name": "2026-27", "is_current": true },
  "editable": true,
  "soft_limit": 2,
  "summary": { "classes": 14, "assigned": 12, "unassigned": 2, "inactive_rows": 0 },
  "classes": [
    { "class_id": 3, "class_name": "5", "section_id": 7, "section_name": "A", "label": "5-A",
      "teacher": { "staff_id": 5, "name": "Anitha Reddy", "employee_no": "HPS001SF0001", "status": "Active" },
      "assigned_on": "2026-06-02T09:15:00.000Z" }
  ],
  "teachers": [
    { "staff_id": 5, "name": "Anitha Reddy", "employee_no": "HPS001SF0001", "status": "Active", "role": "classTeacher",
      "classes": [ { "class_id": 3, "section_id": 7, "label": "5-A" } ], "over_limit": false }
  ],
  "my_classes": [ { "class_id": 3, "section_id": 7, "label": "5-A" } ]
}
```

`editable` is false for a past year or when the caller can't change class teachers. `my_classes` is the signed-in staff member's own classes in that year (empty for others).

### PUT /assignClassTeacher

```json
{ "class_id": 3, "section_id": 7, "staff_id": 5, "replace": true, "reason": "Mid-year change" }
```

`replace` (optional) takes the class from the teacher who has it now; `reason` (optional, at most 200 characters) goes into the history. Reply: `{ "class": "5-A", "teacher": "Anitha Reddy", "action": "Assigned" | "Replaced" | "Unchanged", "warning": null }`.

### DELETE /removeClassTeacher

JSON body: `{ "class_id": 3, "section_id": 7, "reason": "..." }`. The class has no class teacher afterwards. 404 when it had none.

### PUT /saveTeacherClasses/:staff_id

The teacher's **whole list** for the year. Classes not in the list are removed from them; `[]` removes all.

```json
{ "classes": [ { "class_id": 3, "section_id": 7 }, { "class_id": 4 } ], "replace": false, "reason": "..." }
```

At most 50 classes; the same class twice returns 400. Reply: `{ "teacher": "...", "classes": ["5-A", "6"], "warning": null }`.

### POST /copyClassTeachers

Fills this year's empty classes from an earlier year. Start with `"dry_run": true` to preview.

```json
{ "from_academic_year_id": 3, "mode": "same", "dry_run": true }
```

| Field | Meaning |
|---|---|
| `from_academic_year_id` | Optional. Default: the year just before |
| `mode` | `same` (class 2's teacher stays with class 2) or `promoted` (class 2's teacher moves up to class 3, by class order; same section name) |
| `dry_run` | `true`: only show what would be copied |

Only classes **without** a class teacher are filled. Teachers who are no longer active teachers, and classes with no match, are listed in `skipped` with a reason.

```json
{ "from": "2025-26", "to": "2026-27", "mode": "promoted", "saved": false,
  "assignments": [ { "class_id": 4, "section_id": null, "label": "6", "staff_id": 5, "teacher": "Anitha Reddy", "from": "5-A" } ],
  "skipped": [ { "from": "10", "teacher": "Ravi Kumar", "reason": "no next class (the top class passed out)" } ] }
```

### GET /getClassTeacherChanges

`?academic_year_id=&class_id=&staff_id=` (all optional). Newest first: `{ "academic_year": {...}, "changes": [ { "change_id", "class_id", "section_id", "class": "5-A", "action": "Replaced", "old_teacher", "new_teacher", "reason", "changed_by", "changed_on" } ] }`.

### Errors

| Status | When |
|---|---|
| 400 | Missing / extra `section_id`, an inactive class or section, the same class twice, a non-teaching staff member, an inactive teacher, or copying a year onto itself |
| 403 | Not admin / principal (changes), or another school |
| 404 | Staff member not found; nothing to remove |
| 409 | The class already has a class teacher and `replace` was not sent (`errors[]` names who has it); the year has ended (read-only); no earlier year to copy from |

---

## Exams and exam schedules

Each school creates its own exams for the classes it chooses, builds a timetable (schedule) for each class and publishes it. Parents and students then see only the schedule of their own child's class.

| Table | Holds |
|---|---|
| `mst_class_subjects` | The subjects a class studies in a school year. A schedule can only use these |
| `trn_exams` | An exam of a school year: name, type, start / end dates, status |
| `trn_exam_classes` | The classes that sit an exam |
| `trn_exam_schedule` | One **paper**: exam + class + subject + date + start / end time, plus `max_marks` / `pass_marks` (used by marks entry later) and an optional `venue` |
| `trn_exam_schedule_changes` | Every reschedule / cancellation of a paper, with the old and new date / time and the reason. Rows are only ever added |

Schedules are **per class**: every section of class 5 sits the same timetable.

**Exam status**

| Status | Who sees it | What can change |
|---|---|---|
| `Draft` | Staff only | Everything: classes, dates, papers |
| `Published` | Staff, and parents / students of its classes | Papers can be added, rescheduled (with a reason) or cancelled (with a reason); parents of the class are emailed. Classes can be added, not removed |
| `Cancelled` | Staff (kept for the record) | Nothing |

For a published exam, responses also give `state`: `Upcoming`, `Ongoing` or `Completed`, worked out from today's date (India time).

**Rules**

- An exam falls inside its school year; papers fall inside the exam's dates.
- A paper's subject must be one of the class's subjects that year; one paper per subject per exam per class.
- A paper lasts 15 minutes to 6 hours (`HH:MM`, 24-hour). `pass_marks` ≤ `max_marks`.
- **No clashes:** two papers of the same class can't overlap on the same day, across all exams of the year (cancelled papers and exams don't count).
- Exam names are unique (ignoring case) among the school year's exams that aren't cancelled.

**Emails** go to parents of students `Studying` in the class, after the response, on the background mail channel. One email per parent, with one timetable per child. Sent when an exam is published or cancelled, and when papers of a published exam are added, moved or cancelled. Responses give `parents_emailed` (how many are being emailed).

**Auth:** Bearer token. Writes: `superAdmin`, `admin`, `principal`. Staff reads (`getClassSubjects`, `getExams`, `getExamSchedule`): also `classTeacher`, `teacher`. **Headers:** `Authorization`, `school_id`, `school_code`; the parent / student APIs take only `Authorization`. **Body:** `application/json`. Every write locks the school row first.

### POST /saveClassSubjects

Sets the subjects of a class for a year. **The list sent replaces the stored one** (in the order sent). A subject that already has a paper in an exam can't be removed (**409**).

| Field | Type | Rules |
|---|---|---|
| `class_id` | number | Required. Active class of the school |
| `academic_year_id` | number | Optional, default the current year |
| `subjects` | array | Required, 1–30 items `{ "subject_id": 3, "is_optional": false, "periods_per_week": 6 }`. Subjects from `POST /saveSubject` (Active), no repeats. `periods_per_week` (0–20, optional: left out keeps the stored value) is the timetable plan. A subject that has exam papers or timetable periods can't be removed (409) |

```bash
curl -X POST http://localhost:5000/api/v1/saveClassSubjects \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"class_id": 7, "subjects": [{"subject_id": 1}, {"subject_id": 2}, {"subject_id": 3}, {"subject_id": 5, "is_optional": true}]}'
```

**200 OK**: `data.subjects` is the class's list: `{class_subject_id, subject_id, subject_name, subject_code, is_optional, display_order, periods_per_week}`, with `added` / `removed` counts.

### GET /getClassSubjects

Query: `class_id` (required), `academic_year_id` (optional). Same `data` shape as above.

### POST /createExam

Creates an exam as **Draft**.

| Field | Type | Rules |
|---|---|---|
| `exam_name` | string | Required. 2–100 characters: letters, digits, spaces and `. , ( ) / & -` |
| `exam_type` | string | Required. `Unit Test`, `Term`, `Annual`, `Practical` or `Other` (case-insensitive) |
| `start_date`, `end_date` | string | Required, `YYYY-MM-DD`, inside the school year, end on or after start |
| `class_ids` | number[] | Required, 1–100 Active classes of the school |
| `academic_year_id` | number | Optional, default the current year |

```bash
curl -X POST http://localhost:5000/api/v1/createExam \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"exam_name": "Half Yearly", "exam_type": "Term", "start_date": "2027-02-01", "end_date": "2027-02-12", "class_ids": [7, 8, 9]}'
```

**201 Created**

```json
{
  "success": true,
  "message": "Exam Half Yearly created as Draft",
  "data": {
    "exam_id": 12, "academic_year_id": 1, "exam_name": "Half Yearly", "exam_type": "Term",
    "start_date": "2027-02-01", "end_date": "2027-02-12", "status": "Draft", "state": "Draft",
    "published_on": null, "cancel_reason": null,
    "classes": [ { "class_id": 7, "class_name": "5", "papers": 0 }, { "class_id": 8, "class_name": "6", "papers": 0 } ],
    "created_by": 2, "created_on": "2026-12-02T05:00:00.000Z", "updated_by": 2, "updated_on": "2026-12-02T05:00:00.000Z"
  }
}
```

### GET /getExams

Query (all optional): `academic_year_id` (default current), `class_id` (only exams that class sits), `status`. `data.exams` lists exams by start date with their classes and the number of papers per class.

### PUT /updateExam/:exam_id

Any of `exam_name`, `exam_type`, `start_date`, `end_date`, `class_ids` (the full new list). Only what is sent changes.

- New dates must still contain every paper (**409** lists the papers to reschedule first).
- Draft: removing a class also removes its papers (`papers_removed`). Published: classes can be added but not removed (**400**).

### PUT /publishExam/:exam_id

Draft → Published. No body. Every class of the exam needs at least one paper (**400** lists the classes without). Compulsory class subjects without a paper don't block: they come back in `data.warnings`. Parents of the classes are emailed the timetable.

```json
{
  "success": true,
  "message": "Exam Half Yearly published. 412 parent(s) are being emailed.",
  "data": {
    "exam": { "exam_id": 12, "status": "Published", "state": "Upcoming", "...": "..." },
    "warnings": ["Class 7 has no paper for Computer"],
    "parents_emailed": 412
  }
}
```

### PUT /cancelExam/:exam_id

Body `{ "reason": "Merged into the Annual exam" }` (5–500 characters). The exam is kept with `status: Cancelled` and disappears from families' lists. Parents are emailed when it was published.

### PUT /saveExamSchedule

The timetable of **one class** for one exam.

| Field | Type | Rules |
|---|---|---|
| `exam_id` | number | Required. Not cancelled |
| `class_id` | number | Required. A class of the exam |
| `papers` | array | Required, 1–30 papers, one per subject |

Each paper:

| Field | Type | Rules |
|---|---|---|
| `subject_id` | number | A subject of the class that year |
| `exam_date` | string | `YYYY-MM-DD` within the exam's dates |
| `start_time`, `end_time` | string | `HH:MM` 24-hour (`9:30` is accepted); 15 minutes to 6 hours |
| `max_marks` | number | More than 0, up to 1000, 2 decimals at most |
| `pass_marks` | number | 0 to `max_marks` |
| `venue` | string | Optional, up to 100 characters, e.g. `Hall 2` |

- **Draft:** the papers sent replace the class's papers: changed ones are updated, new ones added, papers left out removed.
- **Published:** new subjects are added (parents emailed), and a cancelled subject can be scheduled again. Papers already there keep their date and time: changing them here gives **400** pointing to `/rescheduleExamPaper/:schedule_id`; `max_marks`, `pass_marks` and `venue` can still change. Papers left out stay as they are.
- All papers are checked before anything is saved; clashes give **409** naming both papers.

```bash
curl -X PUT http://localhost:5000/api/v1/saveExamSchedule \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"exam_id": 12, "class_id": 7, "papers": [
        {"subject_id": 1, "exam_date": "2027-02-01", "start_time": "09:30", "end_time": "12:30", "max_marks": 100, "pass_marks": 35},
        {"subject_id": 2, "exam_date": "2027-02-02", "start_time": "09:30", "end_time": "12:30", "max_marks": 100, "pass_marks": 35, "venue": "Hall 2"}
      ]}'
```

**200 OK**: `data` has `added`, `updated`, `removed`, `unchanged`, `parents_emailed` and `papers`, each paper as:

```json
{
  "schedule_id": 41, "exam_id": 12, "class_id": 7, "subject_id": 3, "subject_name": "Maths", "subject_code": "MAT",
  "exam_date": "2027-02-08", "start_time": "09:30", "end_time": "12:30", "max_marks": 100, "pass_marks": 35,
  "venue": null, "status": "Rescheduled",
  "moved_from": { "exam_date": "2027-02-03", "start_time": "09:30", "end_time": "12:30", "reason": "School closed for heavy rain" }
}
```

**409** example:

```json
{
  "success": false,
  "message": "Exam papers clash",
  "errors": [ { "field": "papers.0.start_time", "message": "Telugu clashes with Telugu of Half Yearly (2027-02-01 09:30-12:30)" } ]
}
```

### POST /copyExamSchedule

Copies one class's papers to other classes of the same exam that have no papers yet, for the subjects each target class studies.

```json
{ "exam_id": 12, "from_class_id": 7, "to_class_ids": [8, 9] }
```

**200 OK**: `data.classes`: `{class_id, class_name, copied, skipped_subjects}` per target. The same clash checks apply.

### GET /getExamSchedule

Query: `exam_id` (required), `class_id` (optional). Staff see Draft exams too. `data.exam` plus `data.classes`: `{class_id, class_name, papers: [...]}` with papers in date order, cancelled ones included.

### PUT /rescheduleExamPaper/:schedule_id

| Field | Type | Rules |
|---|---|---|
| `exam_date` | string | Within the exam's dates (widen them with `/updateExam` first) |
| `start_time`, `end_time` | string | As for papers |
| `reason` | string | 5–500 characters |

The old and new slot are logged in `trn_exam_schedule_changes`, the paper's `status` becomes `Rescheduled` and `moved_from` shows where it was. For a published exam the class's parents are emailed. Same slot as now → `Nothing changed`. Clash → **409**.

### PUT /cancelExamPaper/:schedule_id

Body `{ "reason": "..." }`. Draft: the paper is simply removed (`deleted: true`). Published: `status` becomes `Cancelled`, the change is logged and parents are emailed. It can be scheduled again with `/saveExamSchedule`.

### GET /getMyStudents (parent, student)

**Auth:** a `parent` or `student` token only. No school headers. A parent gets each of their children, a student gets themselves, each with their class this year (`null` when not placed), for a child switcher:

```json
{
  "success": true,
  "message": "Students fetched successfully",
  "data": [
    { "id": 4, "st_registration_no": "HPS001ST0001", "first_name": "Ravi", "status": "Active",
      "class": { "academic_year": "2026-27", "class_id": 7, "class_name": "5", "section_id": 12, "roll_no": 27 } },
    { "id": 9, "st_registration_no": "HPS001ST0002", "first_name": "Sita", "status": "Active", "class": null }
  ]
}
```

### GET /getMyExams (parent, student)

**Auth:** a `parent` or `student` token only. No school headers.

| Query | Rules |
|---|---|
| `student_id` | Parent: required when they have more than one child (**400** lists the children's ids). Student: optional, must be themselves |

Published exams of the child's class in the school's current year:

```json
{
  "success": true,
  "message": "Exams fetched successfully",
  "data": {
    "student": { "id": 4, "st_registration_no": "HPS001ST0001", "first_name": "Ravi" },
    "class": { "academic_year": "2026-27", "class_id": 7, "class_name": "5" },
    "exams": [
      {
        "exam_id": 12, "exam_name": "Half Yearly", "exam_type": "Term", "start_date": "2027-02-01", "end_date": "2027-02-12",
        "state": "Upcoming", "papers": 5,
        "next_paper": { "exam_date": "2027-02-01", "start_time": "09:30", "end_time": "12:30", "subject_name": "Telugu" }
      }
    ]
  }
}
```

A child with no class this year (or who has left) gets `class: null` and no exams.

### GET /getMyExamSchedule (parent, student)

Query: `exam_id` (required), `student_id` (as above). The child's class timetable for a published exam: papers in date order, each as above plus `is_today`. Cancelled papers are included with `status: "Cancelled"`; moved papers carry `moved_from`. Draft exams, other classes' exams and other children all return **404**.

### Errors (exam APIs)

| Status | When | `message` |
|---|---|---|
| 400 | Invalid fields; class / subject not in the school or class; dates outside the year / exam; a published paper's date changed via `saveExamSchedule` | `Validation failed` |
| 401 | No / invalid / expired token | `Authorization token missing` |
| 403 | Role not allowed, or the header school isn't the user's own | `You do not have permission to perform this action` / `You can only manage exams of your own school` |
| 404 | Exam, paper or class not found in the school; for families also Draft exams and other children | `Exam 12 not found in this school`, ... |
| 409 | Exam name taken; papers clash; exam already published; exam or paper cancelled; dates would leave papers outside; subject still has papers; paper already has marks (reschedule / cancel); results locked or published (cancel exam) | `Exam already exists`, `Exam papers clash`, ... |

---

## Marks and results

Marks are entered per **paper** (a row of [`trn_exam_schedule`](#exams-and-exam-schedules)) and **section**: one *marks sheet*. When every sheet is submitted, the principal **locks** the results: totals, percentages, grades, pass / fail and ranks are calculated once and stored. **Publishing** shows them to parents and students.

| Table | Holds |
|---|---|
| `trn_marks_sheets` | One per paper and section: `Open` or `Submitted` (who and when) |
| `trn_student_marks` | One row per student per paper: `marks_obtained`, `attendance`, `remarks`, subject `grade` (set at lock). Unique per (paper, student) |
| `trn_exam_results` | Per exam per student, calculated at lock: total, max, %, grade, result, failed subjects, rank in section and class |
| `trn_exam_remarks` | The class teacher's overall remark per student per exam (at most 500 characters), shown on the report card. Unique per (exam, student) |
| `trn_marks_changes` | Corrections after locking: old and new value, reason, who, when (only ever added to) |
| `mst_grade_scales` | The school's grade bands |
| `mst_result_settings` | `show_rank_to_families` |

`trn_exams` also has `results_status`: **Pending** (marks being entered) → **Locked** (frozen, calculated) → **Published** (families see it), with who / when for locking and publishing.

**How results are calculated**

| Attendance | Marks | Total and max | Pass / fail |
|---|---|---|---|
| `Present` | Required, 0 to the paper's `max_marks` (2 decimals) | Counted | Below `pass_marks` in a compulsory subject = fail |
| `Absent` | Empty | Compulsory: 0 out of max (counted). Optional subject: left out | Compulsory: fail |
| `Medical` / `Exempted` | Empty | Left out | Not counted |

- **Percentage** = total ÷ max × 100, 2 decimals. **Grade** from the school's scale (subject grades the same way; `AB` for absent).
- **Result**: `Fail` when any compulsory subject is failed, `Withheld` when no paper counted, otherwise `Pass`. Optional subjects (`is_optional` in class subjects) add to the total only.
- **Ranks** by percentage within the section and within the class, all students except `Withheld`. Equal percentages share a rank: 1, 1, 3.

**Default grade scale** (created for a school the first time it's needed; change it with `/saveResultSettings`):

| From % | 91 | 81 | 71 | 61 | 51 | 41 | 33 | 21 | 0 |
|---|---|---|---|---|---|---|---|---|---|
| Grade | A1 | A2 | B1 | B2 | C1 | C2 | D | E1 | E2 |

**Auth:** Bearer token. Marks entry (`getMarksAccess`, `getMarksSheet`, `saveMarksSheet`, `submitMarksSheet`, Excel): `admin`, `principal`, `classTeacher`, `teacher`, checked per sheet (paper + section):

| Who | May enter |
|---|---|
| `admin`, `principal`, `superAdmin` | Every sheet |
| Class teacher of the class / section in the exam's year ([Class teachers](#class-teachers)) | **Every subject** of that class / section |
| Subject teacher (`subject_mappings` on the staff record) | **Only their subject** in that class, in the mapped section or, for a mapping without a section, every section |

A class teacher who also teaches a subject in another class gets that sheet too. Any other sheet returns 403, e.g. `You can't enter marks for Science in 5-A. You can enter: English in 5, Science in 5-B`.

`GET /getMarksAccess?academic_year_id=` (optional; default the current year) tells the screen what to show: `{ "academic_year_id": 4, "all": false, "class_teacher_of": [ { "class_id": 3, "section_id": 7, "label": "5-A" } ], "subjects": [ { "class_id": 4, "section_id": null, "subject_id": 2, "label": "Mathematics in 6" } ] }`. `all: true` for admin / principal. Lock / unlock / publish / correct / reopen / settings: `admin`, `principal`. Reading results: also `teacher`. `superAdmin` can do everything. **Headers:** `Authorization`, `school_id`, `school_code` (not for `/getMyResults`). **Body:** `application/json`.

Teachers saving different papers don't wait for each other; locking the results waits for saves in progress.

### GET /getResultSettings, PUT /saveResultSettings

```json
{
  "show_rank_to_families": true,
  "grade_scale": [
    { "min_percent": 90, "grade": "A+", "grade_point": 10, "remark": "Outstanding" },
    { "min_percent": 75, "grade": "A" },
    { "min_percent": 60, "grade": "B" },
    { "min_percent": 35, "grade": "C" },
    { "min_percent": 0, "grade": "F" }
  ]
}
```

Send either field or both. `grade_scale` replaces the scale: 2–15 bands, one with `min_percent` 0, no repeated `min_percent` or grade. A percentage gets the band with the highest `min_percent` at or below it. A new scale applies to results calculated from then on (locking, corrections).

### GET /getMarksSheet

Query: `schedule_id` (required), `section_id` (required when the class has sections). Lists every student placed in the class / section in the exam's year (roll-number order, students who left included with their `placement_status`):

```json
{
  "success": true,
  "message": "2 of 3 students entered",
  "data": {
    "exam": { "exam_id": 12, "exam_name": "Unit Test 2", "results_status": "Pending" },
    "paper": { "schedule_id": 41, "subject_id": 1, "subject_name": "Telugu", "exam_date": "2026-11-02", "max_marks": 50, "pass_marks": 18, "status": "Scheduled" },
    "class": { "class_id": 7, "class_name": "5" },
    "section": { "section_id": 12, "section_name": "A" },
    "sheet": { "sheet_id": 3, "status": "Open", "submitted_by": null, "submitted_on": null },
    "total_students": 3,
    "entered": 2,
    "students": [
      { "student_id": 4, "st_registration_no": "HPS001ST0001", "first_name": "Ravi", "roll_no": 1, "placement_status": "Studying",
        "attendance": "Present", "marks_obtained": 45, "remarks": null, "grade": null }
    ]
  }
}
```

`sheet.status` is `Not started` until the first save. `total_students` leaves out students who left without marks.

### PUT /saveMarksSheet

```json
{
  "schedule_id": 41,
  "section_id": 12,
  "marks": [
    { "student_id": 4, "marks_obtained": 45 },
    { "student_id": 9, "attendance": "Absent" },
    { "student_id": 10, "marks_obtained": 38.5, "remarks": "Good improvement" }
  ]
}
```

- `attendance` defaults to `Present` (case-insensitive). `marks_obtained` is required for Present and must be empty otherwise.
- Partial saves are fine; only the students sent change. Up to 300 per request.
- Refused (**409**) when: the exam isn't published, results aren't `Pending` (use `/correctMarks`), the paper is cancelled, the paper's date hasn't come yet, or the sheet is submitted.
- **400** for a student not in this class / section that year, or marks above `max_marks`.

**200 OK**: `added`, `updated`, `unchanged` plus the sheet as in `/getMarksSheet`.

### PUT /submitMarksSheet, PUT /reopenMarksSheet

Body `{ "schedule_id": 41, "section_id": 12 }`. Submit needs marks (or Absent / Medical / Exempted) for every student; the **400** lists who is missing. A submitted sheet can't be edited until the principal reopens it (`reopenMarksSheet`, only while results are `Pending`).

### GET /getExamRemarks, PUT /saveExamRemarks (report-card remarks)

One overall remark per student per exam, written by the **class teacher** of the student's class / section (or `admin` / `principal`). Subject teachers write per-subject `remarks` on the marks sheet instead. Both show on the report card (`exams[].remarks` and `exams[].subjects[].remarks`).

- A class teacher can change remarks until the results are **published** (409 afterwards); admin and principal at any time.
- Remarks can be written before or after the results are locked.

`GET /getExamRemarks?exam_id=7&class_id=3&section_id=7` (`section_id` required when the class has sections):

```json
{
  "exam": { "exam_id": 7, "exam_name": "Unit Test 1", "results_status": "Pending" },
  "class": { "class_id": 3, "class_name": "5", "section_id": 7, "section_name": "A", "label": "5-A" },
  "editable": true,
  "written": 1,
  "students": [
    { "student_id": 21, "roll_no": 1, "first_name": "Anu", "st_registration_no": "HPS001ST0021", "status": "Studying",
      "result": null, "remarks": "Excellent performance. Keep it up!" }
  ]
}
```

`result` (`percentage`, `grade`, `result`) is filled once the results are locked.

`PUT /saveExamRemarks`: only the students sent change; an empty `remarks` removes that student's remark.

```json
{ "exam_id": 7, "class_id": 3, "section_id": 7,
  "remarks": [ { "student_id": 21, "remarks": "Excellent performance. Keep it up!" }, { "student_id": 22, "remarks": "" } ] }
```

Reply: `{ "class": "5-A", "exam_name": "Unit Test 1", "added": 1, "updated": 0, "removed": 1, "written": 1, "students": 32 }`. A student not in the class / section returns 400; another class teacher's class or a subject teacher returns 403.

### GET /getMarksProgress

Query `exam_id`. One row per paper and section that has students:

```json
{
  "exam": { "exam_id": 12, "exam_name": "Unit Test 2", "status": "Published", "results_status": "Pending" },
  "summary": { "sheets": 11, "submitted": 7, "open": 2, "not_started": 2, "ready_to_lock": false },
  "sheets": [
    { "schedule_id": 41, "class_id": 7, "class_name": "5", "section_id": 12, "section_name": "A", "subject_name": "Telugu",
      "exam_date": "2026-11-02", "students": 3, "entered": 3, "sheet_status": "Submitted" }
  ]
}
```

### GET /downloadMarksSheet, POST /uploadMarksSheet

`GET /downloadMarksSheet?schedule_id=&section_id=` returns an `.xlsx` (`marks_<exam>_<class-section>_<subject>.xlsx`): sheet **Marks** with `student_id`, `roll_no`, `st_registration_no`, `first_name`, `attendance` (drop-down), `marks_obtained`, `remarks`, pre-filled with saved marks, and an **Instructions** sheet with the paper details.

`POST /uploadMarksSheet?schedule_id=&section_id=` with `multipart/form-data` field `file`: rows with neither attendance nor marks are skipped; empty attendance with marks means Present. Every row is checked first (errors as `row N.field`); nothing is saved if any row is wrong. Then it saves like `/saveMarksSheet`.

```bash
curl -X POST "http://localhost:5000/api/v1/uploadMarksSheet?schedule_id=41&section_id=12" \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -F "file=@./marks_Unit_Test_2_5-A_Telugu.xlsx"
```

### PUT /lockExamResults/:exam_id

No body. Every sheet must be submitted (**400** lists up to 50 that aren't). Calculates and stores the results of every class, sets the subject grades, and sets `results_status` to `Locked`. Marks can no longer be saved.

```json
{
  "success": true,
  "message": "Results locked and calculated",
  "data": {
    "exam": { "exam_id": 12, "exam_name": "Unit Test 2", "results_status": "Locked", "...": "..." },
    "classes": [ { "class_name": "5", "class_id": 7, "students": 5, "passed": 2, "failed": 2, "withheld": 1, "average_percentage": 73.69 } ]
  }
}
```

### PUT /unlockExamResults/:exam_id

Locked → Pending (not after publishing): the calculated results are removed and sheets can be reopened and edited.

### PUT /publishExamResults/:exam_id

Locked → Published. Parents and students can see the results; parents of students studying in the exam's classes are emailed each child's marks, grade and result (and rank, if shown to families).

### PUT /correctMarks

After locking (Locked or Published). Changes one student's mark with a reason, logs it in `trn_marks_changes` and recalculates that class (other students' ranks can move). For published results, that student's parent is emailed.

```json
{ "schedule_id": 43, "student_id": 9, "marks_obtained": 20, "reason": "Re-evaluation: page 3 not counted" }
```

**200 OK**: `changed`, `subject_name`, `previous` (`{ marks, attendance }`), `mark` (new value and grade), `result` (the student's new total, %, grade, result, ranks), `parents_emailed`. Before locking → **409** (use `/saveMarksSheet`).

### GET /getExamResults

Query: `exam_id`, `class_id` (required), `section_id` (optional). Needs locked or published results. Returns `papers` (subjects in date order), `summary` (`students`, `passed`, `failed`, `withheld`, `average_percentage`, `highest_percentage`) and `students` sorted by rank (section rank when `section_id` is sent), each with `total_obtained`, `total_max`, `percentage`, `grade`, `result`, `failed_subjects`, `rank_section`, `rank_class` and `marks`: one `{ attendance, marks_obtained, grade }` per paper, in the order of `papers`.

### GET /getReportCard/:student_id

Query `academic_year_id` (default current). A student's year: their class / section / roll number and every exam with locked or published results, each with total, %, grade, result, ranks and subjects (`subject_name`, `exam_date`, `max_marks`, `pass_marks`, `attendance`, `marks_obtained`, `grade`, `passed`).

### GET /getMyResults (parent, student)

**Auth:** `parent` or `student` token only, no school headers. Query: `student_id` (parents with more than one child), `academic_year_id` (default current). The same shape as the report card, with **published results only**; `rank_section` / `rank_class` appear only when the school has `show_rank_to_families` on. `/getMyExams` also shows `results_published` per exam.

### Errors (marks APIs)

| Status | When | `message` |
|---|---|---|
| 400 | Invalid fields; student not in the class / section; marks above max; missing `section_id`; sheets not submitted (lock) | `Validation failed`, or `N marks sheet(s) are not submitted ...` |
| 401 | No / invalid / expired token | `Authorization token missing` |
| 403 | Role not allowed, or the header school isn't the user's own | `You do not have permission to perform this action` / `You can only manage marks of your own school` |
| 404 | Paper, exam, class, section or student not found (families: also other children) | `Paper 41 not found in this school`, ... |
| 409 | Exam not published; paper date not reached; sheet submitted; results already locked / published / not locked | e.g. `Results of Unit Test 2 are Locked: use /correctMarks with a reason` |

Exam schedule rules that come from marks: a paper with marks can't be rescheduled or cancelled, and an exam whose results are locked or published can't be cancelled.

---

## Student fees

Each school sets its own **fee heads** (Tuition, Admission, Transport …), the year's **installments** (due dates with a late-fee rule), and a **fee structure** per class: an amount for each head and installment. Each student gets one **due** per head and installment. Payments are taken at the counter and each one gets a **receipt** with a PDF. Online payment is not part of this phase.

| Table | Holds |
|---|---|
| `mst_fee_heads` | Per school: `head_name` (unique), `head_type` **Recurring** (every year) / **One-time** (new admissions only) / **Optional** (only students it is assigned to, e.g. transport), `status` Active / InActive |
| `mst_fee_installments` | Per school year: `installment_name` (unique in the year), `due_date`, `display_order`, late fee `late_fee_type` None / Flat / PerDay, `late_fee_amount`, `late_fee_cap` (PerDay), `grace_days` |
| `trn_fee_structures`, `trn_fee_structure_items` | One structure per (year, class); one item per (head, installment) with its `amount` |
| `trn_student_fee_dues` | One row per (student, year, head, installment): `amount`, `concession_amount`, `net_amount`, `paid_amount`, `late_fee_paid`, `due_date`, `status` **Due / Partly paid / Paid / Waived / Cancelled**, `source` Structure / Optional |
| `trn_fee_concessions` | Per student and year: `concession_type` (Sibling, Staff child, Scholarship, RTE, Other), `mode` Percent / Amount, `value`, one head or all heads, reason, `status` Active / Revoked |
| `trn_fee_receipts`, `trn_fee_receipt_items` | A payment: `receipt_no`, mode, reference, total, late fee, who collected, `idempotency_key`, `status` Active / Cancelled (with reason); one item per due paid (`amount`, `late_fee`) |

**Rules**

- **Money** is in rupees with 2 decimals. The API calculates in paise, so totals are exact.
- **Dues follow the class placement.**
  - Placing a student ([Students in classes](#students-in-classes-and-sections)) or promoting them creates their dues from the class structure.
  - A class correction updates every due that has no payment yet. Promotion moves the student to the new year's structure.
  - When a student leaves or becomes Inactive, their future unpaid dues are cancelled. Reactivating the student brings those dues back.
  - A due that has received money never changes.
- **Late fee** is charged **once per installment**, not once per head.
  - *Flat*: the amount, once the due date plus grace days has passed.
  - *PerDay*: the amount × days late, up to `late_fee_cap`.
  - Whatever late fee was already collected for that installment is subtracted. It's calculated on the payment date and stored on the receipt item.
- **Concessions** apply straight away to every due with no payment yet (the percentage of the due, or a fixed amount off each due). They are never more than the due. Revoking one recalculates those dues.
- **Collecting** has two modes:
  - `items` mode: you name the dues and amounts. Each installment's late fee is added on top unless it's waived.
  - `amount` mode: you give the money handed over. It pays late fees first, then dues, oldest first.
  - Paying more than is owed is refused.
  - Cash needs no reference; every other mode needs `reference_no`.
  - `payment_date` defaults to today and can't be in the future.
- **Waiving** the late fee: admin and principal only.
- **Receipt numbers**: `{school_code}/{yy-yy}/{000001}`, numbered per school per school year, with no gaps and never reused.
  - A repeated submit with the same `idempotency_key` returns the first receipt instead of charging twice.
  - The parent is emailed a copy in the background.
- **Cancelling** a receipt (admin, principal) keeps it on record as Cancelled with the reason and reopens its dues.

**Auth:** Bearer token, headers `Authorization`, `school_id`, `school_code` (except the two family endpoints).

| Who | Can |
|---|---|
| `admin`, `principal` | Everything: setup, concessions, waive late fee, cancel receipts |
| `accountant` | Read setup, collect fees, receipts, reports, reminders. Also reads students, classes and school years |
| `parent`, `student` | `GET /getMyFees`, `GET /downloadMyFeeReceipt/:id` (own children / self) |
| `superAdmin` | Everything, any school |

### Setup

| Method | Endpoint | Body / query | Returns |
|---|---|---|---|
| GET | `/getFeeHeads` | — | `[{ fee_head_id, head_name, head_type, status }]` |
| POST | `/saveFeeHead` | `{ head_name, head_type }` | the head (409 if the name exists) |
| PUT | `/updateFeeHead/:id` | any of `head_name`, `head_type`, `status` | the head. An InActive head is not added to new dues |
| GET | `/getFeeInstallments` | `?academic_year_id` (default current) | `{ academic_year, installments: [...] }` |
| POST | `/saveFeeInstallment` | `{ academic_year_id?, installment_name, due_date, late_fee_type?, late_fee_amount?, late_fee_cap?, grace_days? }` | the installment |
| PUT | `/updateFeeInstallment/:id` | any installment field | `{ installment, dues_moved }`. A new `due_date` also moves dues not yet paid |
| DELETE | `/deleteFeeInstallment/:id` | — | only while no structure or due uses it (409 otherwise) |
| GET | `/getFeeStructures` | `?academic_year_id` | every active class: `structure_id`, `recurring_total`, `one_time_total`, `optional_total` |
| GET | `/getFeeStructure` | `?class_id&academic_year_id` | `{ class, heads, installments, items: [{ fee_head_id, installment_id, amount }] }` |
| PUT | `/saveFeeStructure` | `{ class_id, academic_year_id?, items: [{ fee_head_id, installment_id, amount }] }` | replaces the class's structure; `students_in_class`, `next_step`. Amount 0 = not charged |
| POST | `/copyFeeStructures` | `{ from_academic_year_id, to_academic_year_id }` | `{ copied, skipped }`. Installments matched by name; classes that already have a structure are skipped |
| POST | `/generateFeeDues` | `{ class_id, academic_year_id? }` | applies the structure to the class's students: `{ students, created, updated, cancelled }` |
| POST | `/assignOptionalFee` | `{ fee_head_id, student_ids, academic_year_id? }` | adds that optional head's dues (amounts from each student's class structure): `{ dues_added }` |
| POST | `/removeOptionalFee` | same | cancels those dues if unpaid: `{ cancelled, kept_paid }` |
| GET | `/getFeeConcessions` | `?academic_year_id&student_id` | list |
| POST | `/saveFeeConcession` | `{ student_id, academic_year_id?, fee_head_id? (none = all heads), concession_type, mode, value, reason }` | `{ concession, dues_changed }` |
| PUT | `/revokeFeeConcession/:id` | `{ reason }` | `{ dues_changed }` |

Setup writes (`save…`, `update…`, `delete…`, `copy…`, `generate…`, optional fees, concessions) are admin / principal. The accountant can call the GETs.

### Collection and receipts

**GET /getStudentFees/:student_id** `?academic_year_id` returns the student's statement:

```json
{
  "student": { "id": 41, "st_registration_no": "NPS001ST0041", "first_name": "Aarav", "status": "Active" },
  "academic_year": { "academic_year_id": 3, "year_name": "2026-27" },
  "class": "5-A, roll 1",
  "totals": { "total": 44000, "concession": 0, "net": 44000, "paid": 0, "balance": 44000, "arrears": 0, "overdue": 31000, "late_fee_now": 400, "next_due": "2027-01-10" },
  "dues": [
    { "due_id": 901, "year_name": "2026-27", "head_name": "Tuition fee", "installment_name": "Term 1", "due_date": "2026-06-10",
      "amount": 10000, "concession_amount": 0, "net_amount": 10000, "paid_amount": 0, "balance": 10000,
      "late_fee_now": 100, "late_fee_paid": 0, "overdue": true, "status": "Due" }
  ],
  "concessions": [],
  "receipts": []
}
```

`dues` also lists open dues of **earlier years** (arrears).

**POST /collectFee**

```json
{
  "student_id": 41,
  "items": [{ "due_id": 901, "amount": 10000 }, { "due_id": 902, "amount": 5000 }],
  "payment_mode": "UPI",
  "reference_no": "UPI-889911",
  "payment_date": "2026-12-02",
  "remarks": "Term 1",
  "waive_late_fee": false,
  "idempotency_key": "6f1c0c1e-3b9e-4a59-9d8a-8f0d2b6c1a11"
}
```

Send `amount` (e.g. `"amount": 2000`) instead of `items` to spend the money oldest-first. `201` → `{ "receipt": { receipt_id, receipt_no, total_amount, late_fee_total, items: [...], ... } }`. A replay with the same key returns `200` with the same receipt.

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/getFeeReceipt/:id` | One receipt with items, student, collected / cancelled by |
| GET | `/getFeeReceipts` | `?from&to&payment_mode&status&student_id&search&page&limit`; `summary: { active_receipts, active_total }` |
| GET | `/downloadFeeReceipt/:id` | PDF (A5): school logo and colours, items, total, amount in words. Cancelled receipts are watermarked |
| PUT | `/cancelFeeReceipt/:id` | `{ reason }`: admin / principal |

### Reports

| Method | Endpoint | Query | Returns |
|---|---|---|---|
| GET | `/getFeeDuesReport` | `academic_year_id`, `class_id`, `section_id` | Without `class_id`: per class `students, net, paid, balance, overdue`. With `class_id`: per student |
| GET | `/getFeeDefaulters` | `academic_year_id`, `class_id`, `as_of` (default today), `min_amount` | Students with money overdue on `as_of` (including earlier years), largest first, with parent name / phone / email |
| POST | `/sendFeeReminders` | body `{ student_ids, academic_year_id? }` | Emails each parent their overdue dues in the background: `{ requested, with_overdue_dues, emails_queued }` |
| GET | `/getFeeCollectionReport` | `from`, `to` (default this month) | `totals` (receipts, total, late fee), `cancelled`, `by_day`, `by_mode`, `by_collector`, `by_head` (+ Late fee) |

### Parent and student

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/getMyFees` | `?student_id` (parents with more than one child). The statement for the current year, without concession details |
| GET | `/downloadMyFeeReceipt/:id` | PDF of a receipt of their own child / themselves (404 otherwise) |

### Errors (fee APIs)

| Status | When | Example `message` |
|---|---|---|
| 400 | Invalid fields; overpayment; `reference_no` missing for a non-cash mode; future `payment_date`; head / installment not of this school or year | `Validation failed` (e.g. `amount`: `The most that can be paid now is Rs. 12,000.00`) |
| 401 | No / invalid token | `Authorization token missing` |
| 403 | Role not allowed (e.g. accountant changing setup or waiving a late fee) | `Only the admin or principal can waive a late fee` |
| 404 | Student, due, receipt, head, installment, class not found (families: other children) | `Receipt 12 not found` |
| 409 | Duplicate head / installment name; installment in use; receipt already cancelled; idempotency key used for another student; due not open | `This idempotency_key was already used for another payment` |

---


## Periods and timetables

Each school sets its **timings** (bell schedules) per school year, says which schedule each **weekday** follows, and can give some classes **their own timings** (e.g. LKG–2 finish earlier). Every section (or class without sections) then gets a **timetable**: a grid of days × periods, where each cell is a subject, a teacher and an optional room.

| Table | Holds |
|---|---|
| `mst_bell_schedules` | Per school year: `schedule_name` (unique in the year), `is_default` |
| `mst_bell_slots` | The rows of a schedule in order: `slot_type` **Period / Break / Lunch / Assembly**, `label`, `start_time`, `end_time`, `period_no` (1, 2, 3 … for periods) |
| `mst_school_days` | Per year and weekday (1 = Monday … 7 = Sunday): `schedule_id`, or NULL for a holiday |
| `mst_class_day_schedules` | A class following another schedule on a weekday |
| `mst_class_subjects.periods_per_week` | The weekly plan per subject (set with [`/saveClassSubjects`](#exams-and-exam-schedules)) |
| `trn_timetables` | One per (year, class, section): `status` **Draft → Published** |
| `trn_timetable_entries` | One per (timetable, day, slot): `subject_id`, `staff_id` (nullable), `room` |
| `trn_timetable_changes` | Cell changes after publishing: old → new text, reason, who, when (only ever added to) |

**Rules**

- **Timings**
  - Rows must be in time order without overlaps, and a schedule needs at least one Period.
  - The first schedule of a year becomes the default.
  - Until working days are saved, Monday–Saturday follow the default schedule and Sunday is a holiday.
- **Which timings a class follows on a day:** the class's own schedule for that day if it has one, otherwise the school's schedule for the day. On a holiday, the class has no timings.
- **Cells**
  - The period must be a Period slot of that day's timings for the class.
  - The subject must be one of the class's subjects for the year.
  - A teacher must be **Active** and **mapped** to that class (the section, or all sections) and subject in [staff details](#staff-teachers-class-teachers-admins-principals).
- **No teacher clash:** a teacher can't have overlapping periods on the same day, across all classes and schedules. Different timings are compared by clock time, so Primary 09:00–09:40 clashes with Regular 09:00–09:45.
- **Checks on changes to timings or working days**
  - Re-timing a schedule, changing working days or changing class timings is refused (409) if it would make a teacher clash.
  - A slot used in a timetable can't be removed or turned into a break.
  - A schedule in use can't be deleted.
  - A class subject that's in the timetable can't be removed.
- **Hidden periods:** when timings or working days change, periods that are no longer on a class's timings stop showing. The responses report `hidden_cells`, `getTimetable` warns about them, and saving the grid drops them.
- **Draft and Published**
  - Drafts are seen only by staff.
  - Publishing shows the timetable to teachers (`getMyTimetable`) and families (`getMyChildTimetable`).
  - After publishing, every cell change is logged with the optional `reason`.

**Auth:** Bearer token; headers `Authorization`, `school_id`, `school_code` (not for `getMyTimetable` / `getMyChildTimetable`).
- **Writes:** `admin`, `principal` (and `superAdmin`).
- **Reads:** also `classTeacher` and `teacher`.
- **Families:** `getMyChildTimetable` is for `parent` and `student`.

### Timings

| Method | Endpoint | Body / query | Returns |
|---|---|---|---|
| GET | `/getBellSchedules` | `?academic_year_id` (default current) | `schedules` (with `slots`), `days` (7 rows: `day_of_week`, `schedule_id` or null), `days_configured`, `class_schedules` |
| POST | `/saveBellSchedule` | `{ schedule_id?, academic_year_id?, schedule_name, is_default?, slots: [{ slot_id?, slot_type, label?, start_time, end_time }] }` | `{ schedule, hidden_cells }`. Send `schedule_id` to update: slots with a `slot_id` are kept and updated, new ones added, missing ones removed |
| DELETE | `/deleteBellSchedule/:id` | — | only when no weekday, class or timetable period uses it |
| PUT | `/saveSchoolDays` | `{ academic_year_id?, days: [{ day_of_week, schedule_id \| null }] }` | days left out are holidays; at least one working day |
| PUT | `/saveClassSchedules` | `{ academic_year_id?, class_ids, schedule_id \| null, days? }` | `schedule_id: null` = back to the school's timings; `days` default every working day |
| POST | `/copyBellSchedules` | `{ from_academic_year_id, to_academic_year_id }` | copies schedules, slots, weekdays and class timings into a year that has none |

```json
POST /saveBellSchedule
{
  "schedule_name": "Regular",
  "slots": [
    { "slot_type": "Assembly", "start_time": "08:45", "end_time": "09:00" },
    { "slot_type": "Period", "start_time": "09:00", "end_time": "09:45" },
    { "slot_type": "Period", "start_time": "09:45", "end_time": "10:30" },
    { "slot_type": "Break", "label": "Short break", "start_time": "10:30", "end_time": "10:45" },
    { "slot_type": "Period", "start_time": "10:45", "end_time": "11:30" }
  ]
}
```

### Class timetables

| Method | Endpoint | Body / query | Returns |
|---|---|---|---|
| GET | `/getTimetables` | `?academic_year_id` | every class / section: `timetable` (status), `filled`, `periods_in_week`, `planned_per_week`, `without_teacher` |
| GET | `/getTimetable` | `?class_id&section_id&academic_year_id` (`section_id` required when the class has sections) | `days` (each with its schedule and slots), `rows` (see below), `entries`, `load` (per subject: `periods_per_week`, `placed`, the `teachers` allowed), `warnings` |
| PUT | `/saveTimetable` | `{ class_id, section_id?, academic_year_id?, entries: [{ day_of_week, slot_id, subject_id, staff_id?, room? }], reason? }` | replaces the whole grid (cells left out become empty): `added`, `changed`, `removed`, `changes_logged`, `short_of_plan` |
| POST | `/publishTimetable` | `{ class_id, section_id?, academic_year_id? }` | Draft → Published (needs at least one period) |
| POST | `/copyTimetable` | `{ from: { class_id, section_id?, academic_year_id? }, to: { … }, replace? }` | copies by day and period number (any class, any year). Subjects the target doesn't study are `skipped`; teachers not mapped there or who'd clash are left empty (`teachers_left_empty`). A target with periods needs `replace: true` |
| GET | `/getTimetableChanges` | `?class_id&section_id&academic_year_id` | the change log, newest first |

`rows` lines up days that follow different timings. Each row is the main schedule's slot (or an extra period number), and `slots[day]` is that row's slot on each day: matched by period number for periods, by position for breaks. It is `null` when the day has no such period.

Errors on save are listed per cell, for example `entries.3.staff_id: Staff 7 isn't an active teacher mapped to Mathematics for 5-A (Monday Period 1)`. A clash is a 409 that names both periods: `Anitha Reddy is in 5-A Period 1 (09:00-09:45) and 5-B Period 1 (09:00-09:45) on Monday`.

### Teachers and families

| Method | Endpoint | Who | Notes |
|---|---|---|---|
| GET | `/getTeacherTimetable?staff_id&academic_year_id` | staff | a teacher's periods per working day in time order, drafts included with `draft: true` |
| GET | `/getMyTimetable` | the signed-in staff member | own week from **published** timetables, plus `today` |
| GET | `/getFreeTeachers?day_of_week&slot_id&academic_year_id` | staff | active teachers (with subject mappings) with no overlapping period then, fewest periods that day first |
| GET | `/getMyChildTimetable?student_id` | `parent`, `student` | the child's section timetable when published (`published: false` otherwise), with teacher names and rooms |
| GET | `/downloadTimetable?class_id&section_id` or `?staff_id` | staff | A4 landscape PDF with the school logo; drafts marked |

---


## School assistant (chat)

A chatbot for every signed-in user that answers questions from the school's own records. **No AI service or LLM is used**: the message is cleaned, matched against a fixed list of question types (intents) with keywords, synonyms and typo tolerance, and the matching intent runs a fixed query through the same services as the screens. So answers follow the same access rules as the APIs, and nothing from the message is ever put into SQL text.

| Table | Holds |
|---|---|
| `trn_chat_unanswered` | Questions the assistant couldn't match: `school_id`, `user_id`, `role_name`, `message`, `created_on` (only ever added to). Admins and principals can ask "show unanswered questions" to see them. |

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/chatStart` | — | `{ greeting, suggestions[] }` for the user's role |
| POST | `/chat` | `{ message, context?, action? }` | a reply (below) |

- Any signed-in role may call both. School headers are optional. Without them, the user's own school is used. The super admin sends the headers of the school they picked.
- `message`: at most 300 characters.
- `context`: the `context` of the previous reply, sent back as it was received. It lets short follow-ups refine the last answer, for example "only 5-A", "above 10000", "as of 31 december", "whole school" or "show all". A complete new question starts fresh.
- `action`: a button's `action`. It runs that intent with those filters directly, without matching any text. The role check still applies.
- `context.form` (only while registering a student): `{ step, values, back? }`, the field being asked and the answers so far. Send it back unchanged like the rest of `context`. Values are at most 600 characters each (40 at most), and all of them are checked again in full before saving.

**Reply**

```json
{
  "intent": "fee_defaulters",
  "text": "6 students have overdue fees as of 3 Dec 2026. Total overdue: ₹98,000.",
  "lines": ["By class: 5-A: 1 · 5-B: 2 · 4: 3"],
  "chart": null,
  "table": { "columns": ["#", "Student", "Class", "Overdue", "Oldest due", "Parent", "Phone"], "rows": [["1", "Aarav", "5-A", "₹20,000", "10 Jun 2026", "K. Suresh Kumar", "98xxxxxxxx"]], "numeric": [3], "more": 0 },
  "buttons": [
    { "label": "Send reminders", "action": { "intent": "fee_reminders", "slots": { "confirm": false } } },
    { "label": "Open fee reports", "link": "/fee-reports" }
  ],
  "context": { "intent": "fee_defaulters", "slots": {} }
}
```

- `table` shows 10 rows. `more` says how many rows are hidden, and "show all" shows up to 100.
- `chart` (when a picture helps) is drawn by the widget as horizontal bars, one row per label:
  `{ title, unit: "count" | "rupees", labels[], series: [{ name, values[] }], stacked? }`.
  - One series: plain bars, used for class-wise strength and collection per day.
  - Two series: grouped bars, used for this year against last year.
  - `stacked: true`: one bar split into parts, used for paid and still to pay per class.
  - The table under the chart always holds the same numbers.
- A button has one of three forms:
  - `message`: sent as the next message;
  - `action`: runs that intent;
  - `link` (+ `query`): opens a screen.

**What it understands**

| Who | Examples | Uses |
|---|---|---|
| Admin, principal, accountant | "how many students due fee show me list", "fee defaulters above 10000 in 5-A" | `getFeeDefaulters` |
| | "how many students paid fee", "how many students pending fee", "fee paid students in class 5", "fee status of 9-A", "how many students paid fees this month", "how many students paid fee last year" | fee status of each student this year (or last year): **paid in full** (nothing left), **up to date** (only installments not due yet are left), **overdue** (a due date has passed; how many of them paid nothing). Whole school: counts per class / section with a chart. One class: the students asked about (who has paid / who has pending fees). With a date range: the students who paid in it, from the receipts |
| | "send reminders" (asks to confirm first) | `sendFeeReminders` |
| | "how much collected today", "collection last month", "fee collected on 2/12" | `getFeeCollectionReport` |
| | "class wise fee summary", "how much fee pending in class 5" | `getFeeDuesReport` |
| | "aarav fee details", "fee of ZZT001ST0001", "Akhil Reddy fee all years" / "total years" / "year wise", "aarav fee last year", "aarav fees 2024-25", then "last year" / "this year" as a follow-up | `getStudentFees`. This year: what is left (with unpaid dues of earlier years). All years: one row per year with class, fees, paid, balance, payments and status (paid in full / up to date / overdue). An earlier year: every due of that year with what was paid, and that year's payments |
| Admin, principal, teachers | "how many students", "class wise strength", "how many boys in 5-A" | student counts this year |
| | "compare last year and current year student strength", "strength last year vs this year", "year wise strength of class 4" | this year's strength against the previous school year, per class (per section for one class), with a chart. A year's strength counts everyone placed that year except students who left |
| | "students in 5-B", "show me list of class 2", "diya" (find a student) | class list / search. Parent phone numbers are shown only to admin, principal and accountant |
| | "timetable of 5-A tomorrow", "whole week" | `getTimetable` |
| | "my periods today", "my next period", "Ravi's timetable monday" | `getMyTimetable`, `getTeacherTimetable` |
| | "who is free in period 3 today", "who is free now" | `getFreeTeachers` |
| | "upcoming exams", "class teacher of 5-A", "who is class teacher of 2 class" (a class with sections lists each section) | `getExams`, `trn_class_teachers` (current year) |
| | "what is the time of class 4", "class 4 timings", "when does school start", "lunch break time", "timings on saturday" | bell schedules: the day's start / end, periods and breaks, plus the week (e.g. Mon–Fri 8:45 AM – 3:15 PM · Sat 8:45 AM – 12:15 PM). A class's own timings win over the school's |
| | "marks of Aarav", "quarterly marks of Ravi", "marks of student" (asks which) | `getReportCard`: the latest exam with results (or the exam named) with marks per subject, grade, result and rank, plus every exam's percentage. Buttons switch to the other exams |
| | "results of 5-A", "unit test 1 result of class 4", "class wise results" (asks which class) | `getExamResults`: passed out of total, average, highest, who failed and the rank list |
| Everyone | "what is this application", "how to register a student", "what details are needed for admission", "how to collect fees", "how to make the timetable", "how to pay fees", "I forgot my password" | the app guide (below) |
| Admin, principal, class teacher | "register a new student", "add student", "new admission" | a guided form (below), saved with `saveStudentDetails` |
| Admin, principal | "how many teachers", "timetable status", "show unanswered questions" | staff list, `getTimetables`, `trn_chat_unanswered` |
| Parent, student | "how much fee is due", "payment history", "timetable tomorrow", "school timings", "next exam", "latest results", "who is the class teacher" | `getMyFees`, `getMyChildTimetable`, `getMyExams`, `getMyResults` |

- **Wording:**
  - Spelling slips are accepted ("studnets", "feess", "collecton", "ishan" for Ishaan).
  - Synonyms are accepted ("pending", "balance", "not paid" all mean due).
  - Dates can be written as "today", "tomorrow", "yesterday", "this month", "last month", "31 december", "2/12" or "2026-12-31".
  - Days can be written as "monday" … "sunday".
  - Classes can be written as "5-A", "5a", "class 5 section b", "lkg" or "V".
- **Missing details:** when something is missing (the class, the section, the period, or which child), the reply asks and offers buttons.
- **Parents with several children** are asked "Which child?" once. The child is then remembered in `context`.
- **Marks for staff** come from exams whose results are locked or published, and the reply notes when they are not yet published to parents. Parents and students still see only published results of their own children. The marks word must be spelt exactly ("marks", "results", "grade", "rank"), so "mars" is never read as marks.
- **Names are not typos**: a word of a student or staff name of the school ("Reddy") is never read as a misspelt word ("ready").
- **Years**: "last year", "this year", a year name ("2024-25", "2025-2026") and "all years" / "total years" / "year wise" pick the school year for student fees and fee status.
- **Questions for another role** ("fee defaulters" from a teacher) get *"Sorry, that information isn't available for your login."*
- **Anything not understood** is logged in `trn_chat_unanswered` and answered with suggestions for the role.

**App guide**

Questions about using the application get a fixed, hand-written answer instead of data. These are "what is this application", or any question with "how to / how do I / steps / where can I / what details / required" about a topic. Each answer has the steps on the real screens and buttons that open them. The topics are:

- about the app;
- registering a student, with the details needed shown as a table;
- Excel upload;
- changing student details;
- adding staff;
- classes and subjects;
- class lists and promotion;
- academic years;
- fee setup, fee collection and fee reports;
- timetable;
- exams;
- marks and results;
- passwords and user IDs;
- for families: fees, documents, timetable, exams and results;
- school logo and colours.

How the guide behaves:
- **Different answer for each role.** "What is this application" lists only the parts a parent or a staff member can use. A topic the user's role doesn't do is answered with who does it (a parent asking how to register a student is told that admissions are done by the school office).
- **Data questions still get data.** "How many students" or "how much collected today" never reach the guide.
- **No logging.** Guide answers are fixed text from `services/chat/chat-guide.ts` and are not stored anywhere.

**Registering a student in the chat**

The assistant asks for one field at a time, in this order: name, gender, date of birth, blood group, class (and section), admission date, the student's Aadhaar, the father's Aadhaar, then the parents' names, mobiles, the mother's Aadhaar, email, address, state, district, city, PIN code, nationality, religion and caste.

- **Each answer is checked straight away** with the same rules as `saveStudentDetails`, and a wrong answer is asked again with the reason. It also accepts everyday forms:
  - "boy" / "girl";
  - dates day first ("14-06-2019", "14 June 2019") or "today";
  - "o positive" for O+;
  - Aadhaar numbers with spaces;
  - "+91 98480 22338" for a mobile.
- **Duplicate check:** a student Aadhaar that is already registered in the school is refused at once.
- **Existing families:** if the father's (or the mother's) Aadhaar belongs to a family already in the school, the parent and home details are filled in from that family's record, and the student is linked to the same parent login. The assistant then goes straight to the summary.
- **Home location:** the state question offers "Same as school (town)", which sets the state, district and city in one tap.
- **Summary and save:** at the end, a summary table shows every detail, with Aadhaar numbers masked. Then:
  - "Change a detail" (or "change father name") asks that field again and returns to the summary.
  - "Save student" calls `saveStudentDetails`. It creates the student, the logins and the emails exactly as the Students screen does. If an email could not be sent, the reply shows the temporary passwords so staff can pass them on.
- **Navigation:** "back" goes to the previous question, and "cancel" stops without saving anything.
- **Not covered in the chat:** documents (photo, Aadhaar copy) are uploaded later, as with the Students screen. The address is limited to 300 characters, the chat message limit.

## Locations

Dropdown data for forms such as [`/saveStudentDetails`](#post-savestudentdetails): load the states, then the districts of the chosen state, then the cities of the chosen district. The data is seeded by `npm run migrate`: 36 states / union territories, 784 districts and about 7,000 cities (see [`data/README.md`](../data/README.md)).

All three endpoints:

- **Auth:** none. These are open endpoints, so no token or school headers are needed.
- Send `Cache-Control: public, max-age=3600`, so browsers can reuse the lists for an hour.
- Return only `Active` rows, sorted by name.
- Return `data` as an array. There is no pagination (the largest district has 131 cities).

`lgd_code` is the state's or district's code in the government's Local Government Directory. Use `state_id` / `district_id` / `city_id` for everything in this API.

### GET /states

Lists all states and union territories.

**Example**

```bash
curl http://localhost:5000/api/v1/states
```

**200 OK**

```json
{
  "success": true,
  "message": "States fetched successfully",
  "data": [
    { "state_id": 1, "state_name": "Andaman and Nicobar Islands", "state_type": "UT", "lgd_code": 35 },
    { "state_id": 2, "state_name": "Andhra Pradesh", "state_type": "State", "lgd_code": 28 },
    { "state_id": 3, "state_name": "Arunachal Pradesh", "state_type": "State", "lgd_code": 12 }
  ]
}
```

`state_type` is `State` or `UT` (union territory).

### GET /districts?state_id=

Lists the districts of one state.

**Query parameters**

| Parameter | Required | Rules |
|---|---|---|
| `state_id` | Yes | Positive whole number, from [`GET /states`](#get-states) |

**Example**

```bash
curl "http://localhost:5000/api/v1/districts?state_id=2"
```

**200 OK**

```json
{
  "success": true,
  "message": "Districts fetched successfully",
  "data": [
    { "district_id": 4, "state_id": 2, "district_name": "Alluri Sitharama Raju", "lgd_code": 745 },
    { "district_id": 5, "state_id": 2, "district_name": "Anakapalli", "lgd_code": 744 },
    { "district_id": 19, "state_id": 2, "district_name": "NTR", "lgd_code": 749 }
  ]
}
```

### GET /cities?district_id=

Lists the cities (towns) of one district.

**Query parameters**

| Parameter | Required | Rules |
|---|---|---|
| `district_id` | Yes | Positive whole number, from [`GET /districts`](#get-districtsstate_id) |

**Example**

```bash
curl "http://localhost:5000/api/v1/cities?district_id=19"
```

**200 OK**

```json
{
  "success": true,
  "message": "Cities fetched successfully",
  "data": [
    { "city_id": 138, "state_id": 2, "district_id": 19, "city_name": "Guntupalle" },
    { "city_id": 139, "state_id": 2, "district_id": 19, "city_name": "Ibrahimpatnam" },
    { "city_id": 147, "state_id": 2, "district_id": 19, "city_name": "Vijayawada" }
  ]
}
```

### Errors (all three)

| Status | When | `message` |
|---|---|---|
| 400 | `state_id` / `district_id` missing or empty | `Validation failed`: `{ "field": "state_id", "message": "state_id is required" }` |
| 400 | Not a positive whole number, e.g. `abc`, `0`, `1.5` | `Validation failed`: `{ "field": "state_id", "message": "state_id must be a positive whole number" }` |
| 404 | No active state with that `state_id` | `State <state_id> not found`, e.g. `State 99 not found` |
| 404 | No active district with that `district_id` | `District <district_id> not found`, e.g. `District 9999 not found` |

An existing state or district always has at least one district or city, so an empty `data` array doesn't occur with the seeded data.

---

## School masters: departments, teacher roles, subjects

Per-school lookup lists. All three work the same way; only the fields differ.

| Table | Create | List | Update | Fields |
|---|---|---|---|---|
| `mst_departments` | `POST /saveDepartment` | `GET /getDepartments` | `PUT /updateDepartment/:id` | `department_name` |
| `mst_teacher_roles` | `POST /saveTeacherRole` | `GET /getTeacherRoles` | `PUT /updateTeacherRole/:id` | `teacher_role_name` |
| `mst_school_subjects` | `POST /saveSubject` | `GET /getSubjects` | `PUT /updateSubject/:id` | `subject_name`, `subject_code` |

Each can also be created in bulk from Excel. See [Bulk upload (Excel)](#bulk-upload-excel).

| Table | Bulk upload | Template |
|---|---|---|
| `mst_departments` | `POST /bulkUploadDepartments` | `GET /downloadDepartmentTemplate` |
| `mst_teacher_roles` | `POST /bulkUploadTeacherRoles` | `GET /downloadTeacherRoleTemplate` |
| `mst_school_subjects` | `POST /bulkUploadSubjects` | `GET /downloadSubjectTemplate` |

`:id` is `department_id`, `teacher_role_id` or `subject_id`.

**Auth:** Bearer token. **Roles:** `superAdmin` (any school), or `admin`, `principal`, `classTeacher` (own school only). `teacher` and `parent` get 403, also on the list endpoints.

**Headers:** `Authorization`, `school_id`, `school_code`, the same as [`/getStudentDetails`](#get-getstudentdetails). Records are always read from and written to that school.

**Body:** JSON (`Content-Type: application/json`).

| Field | Rules |
|---|---|
| `department_name`, `teacher_role_name`, `subject_name` | 2–100 characters: letters, digits, spaces and `& ( ) . , / ' -`. Trimmed, and repeated spaces are collapsed |
| `subject_code` | 1–20 characters: letters, digits and `-`. Stored in uppercase (`mat-101` → `MAT-101`) |
| `status` | Update only: `A` (active) or `I` (inactive), case-insensitive. Not accepted on create or bulk upload: new records are always saved as `A` (a `status` sent on create is ignored) |

### Duplicates

Within a school, these must be unique. The check ignores case, so `Maths` and `maths` count as the same record:

- department: `department_name`
- teacher role: `teacher_role_name`
- subject: `subject_name`, and separately `subject_code`

Saving a record that already exists, or renaming one to a value another record uses, returns **409**. Inactive records still count. Reactivate them with update (`"status": "A"`) instead of creating them again. Unique indexes in the database enforce this too, so two identical requests sent at the same time can't both succeed.

```json
{
  "success": false,
  "message": "Subject already exists",
  "errors": [
    { "field": "subject_name", "message": "A subject with name \"mathematics\" already exists in this school" },
    { "field": "subject_code", "message": "A subject with code \"MAT-101\" already exists in this school" }
  ]
}
```

### Create

```bash
curl -X POST http://localhost:5000/api/v1/saveSubject \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{ "subject_name": "Mathematics", "subject_code": "MAT-101" }'
```

**201 Created**

```json
{
  "success": true,
  "message": "Subject saved successfully",
  "data": {
    "subject_id": 1,
    "school_id": 1,
    "subject_name": "Mathematics",
    "subject_code": "MAT-101",
    "status": "A",
    "created_on": "2026-11-29T13:36:31.000Z",
    "modified_on": "2026-11-29T13:36:31.000Z",
    "created_by": 2,
    "updated_by": 2
  }
}
```

`created_by` and `updated_by` hold the `mst_users.id` of whoever created or last changed the record.

### List

Query parameters (all optional): `page` (default `1`), `limit` (default `20`, max `100`), `status` (`A` / `I`), and `search` (partial, case-insensitive match on the name, and on `subject_code` for subjects). Newest first.

```json
{
  "success": true,
  "message": "Departments fetched successfully",
  "data": {
    "departments": [ { "department_id": 1, "school_id": 1, "department_name": "Computer Science", "status": "A", "...": "..." } ],
    "pagination": { "page": 1, "limit": 20, "total_records": 1, "total_pages": 1 }
  }
}
```

The list key is `departments`, `teacher_roles` or `subjects`. If there are no matches, the response is still 200, with `No departments found` (etc.) and an empty list.

### Update

Partial update: send only the fields you want to change. You must send at least one field. If everything you send matches what is already stored, the response is 200 with `Nothing changed` and `changed_fields: []`.

```bash
curl -X PUT http://localhost:5000/api/v1/updateDepartment/1 \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" -d '{ "status": "I" }'
```

```json
{
  "success": true,
  "message": "Department updated successfully",
  "data": {
    "record": { "department_id": 1, "school_id": 1, "department_name": "Computer Science", "status": "I", "...": "..." },
    "changed_fields": ["status"]
  }
}
```

### Bulk upload (Excel)

Creates many records from one `.xlsx` file. The blank templates are in [`templates/`](../templates/) in the repo, and the API also serves them:

| Template file | Data sheet | Columns (row 1) |
|---|---|---|
| `departments_bulk_upload_template.xlsx` | `Departments` | `department_name` |
| `teacher_roles_bulk_upload_template.xlsx` | `TeacherRoles` | `teacher_role_name` |
| `subjects_bulk_upload_template.xlsx` | `Subjects` | `subject_name`, `subject_code` |

Each template also has an `Instructions` sheet listing the rules and an example for each column. There is no `status` column: every uploaded record is saved as active (`A`). Use update to deactivate one.

**Download a template:** `GET /downloadDepartmentTemplate`, `/downloadTeacherRoleTemplate`, `/downloadSubjectTemplate`. These need a Bearer token for one of the same roles. The school headers aren't needed.

```bash
curl -OJ http://localhost:5000/api/v1/downloadSubjectTemplate -H "Authorization: Bearer <token>"
```

**Upload:** `multipart/form-data` with one field, `file` (the `.xlsx`, up to `MAX_BULK_FILE_SIZE_MB` (default 5 MB) and `MAX_BULK_ROWS` (default 1000) records). The auth, roles and headers are the same as for create.

```bash
curl -X POST http://localhost:5000/api/v1/bulkUploadSubjects \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -F "file=@templates/subjects_bulk_upload_template.xlsx"
```

How the file is read:

- Row 1 must keep the column names. Matching ignores case, so `Department Name` also works. Column order doesn't matter, and any extra columns are ignored.
- Every later row is one record. Blank rows are skipped. The named data sheet is read, or the first sheet if it was renamed.
- Each row follows the same rules as create: names are trimmed, codes are uppercased, and every record is saved with `status` `A`. Numbers are read as text, so a code of `101` is saved as `"101"`.

**All or nothing.** The whole file is checked before anything is saved. If any row fails, **nothing** is saved, and the response lists every problem with its Excel row number. Fix the rows and upload the same file again.

| Check | Status | Example `errors[]` entry |
|---|---|---|
| Field rules | 400 `Validation failed` | `{ "field": "row 3.subject_name", "message": "subject_name must be at least 2 characters" }` |
| Same name / code twice in the file (ignores case) | 400 `Validation failed` | `{ "field": "row 5.subject_name", "message": "name \"zz physics\" is repeated: already used in row 2 of this file" }` |
| Already exists in this school, including inactive records | 409 `Subject already exists` | `{ "field": "row 4.subject_code", "message": "A subject with code \"MAT-101\" already exists in this school" }` |
| Not an `.xlsx`, unreadable, wrong header row, no data rows, too many rows | 400 `Validation failed` | `{ "field": "file", "message": "Row 1 must contain the column(s): subject_name, subject_code. Download the template and keep its header row" }` |

**201 Created**

```json
{
  "success": true,
  "message": "2 subjects uploaded successfully",
  "data": {
    "inserted_count": 2,
    "subjects": [
      { "subject_id": 7, "school_id": 1, "subject_name": "Physics", "subject_code": "PHY-101", "status": "A", "...": "..." },
      { "subject_id": 8, "school_id": 1, "subject_name": "Chemistry", "subject_code": "CHE-101", "status": "A", "...": "..." }
    ]
  }
}
```

The list key is `departments`, `teacher_roles` or `subjects`.

**Changing a template:** edit `src/constants/bulk-templates.ts` and run `npm run templates`. The upload parser reads the same definitions, so the parser and the files can't get out of sync.

### Errors

| Status | When | `message` |
|---|---|---|
| 400 | Missing headers, invalid field, empty update body, or a bulk-upload file / row error | `Validation failed` |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | Role isn't `superAdmin`, `admin`, `principal` or `classTeacher` | `You do not have permission to perform this action` |
| 403 | `school_id` header isn't the user's own school | `You can only access departments of your own school` (or teacher roles / subjects) |
| 403 | The school is inactive | `This school is inactive` |
| 404 | Update: the id doesn't exist in this school | `Department 99 not found in this school` |
| 404 | Template download: the file is missing on the server (run `npm run templates`) | `Template ... not found on the server: run npm run templates` |
| 409 | Duplicate (see above), also for a bulk-upload row | `Department already exists` / `Teacher role already exists` / `Subject already exists` |

---

## Staff: teachers, class teachers, admins, principals

One record per staff member of a school, in `mst_staff`. Each record gets its own login in `mst_users`. The `role` chosen on save becomes the login's role.

| Endpoint | Purpose |
|---|---|
| `POST /saveStaffDetails` | Create a staff member and their login (JSON, or multipart with a `photo`) |
| `GET /getStaffDetails` | List staff (paginated, filterable) |
| `GET /getStaffDetails/:id` | One staff member |
| `PUT /updateStaffDetails/:id` | Partial update, including role, class teacher class, subject mappings, status and photo |
| `POST /bulkUploadStaff` | Excel upload of staff details |
| `GET /downloadStaffTemplate` | Blank Excel template |

`:id` is `staff_id`.

**Auth:** Bearer token. **Roles:** `superAdmin` (any school), `admin` and `principal` (own school only). Other roles get 403.

| Caller | Staff roles they can create, edit and re-send logins for |
|---|---|
| `superAdmin`, `admin` | `teacher`, `classTeacher`, `admin`, `principal` |
| `principal` | `teacher`, `classTeacher` only. A principal also can't edit an existing admin or principal record |

Nobody can change their own role or deactivate themselves (403).

**Headers:** `Authorization`, `school_id`, `school_code`. Records are always read from and written to that school.

### Tables

- **`mst_staff`** holds one row per staff member, linked by `school_id`. Its `user_id` is the `mst_users.id` of the login. `employee_no` is `<school_code>SF<4 digits>` (e.g. `HPS001SF0001`) and is also the login user ID.
- **`mst_staff_subject_mappings`** holds one row per class + section + subject a teacher teaches. `section_id` is NULL when the mapping covers every section of the class.
- **Class teachers** are kept per school year in `trn_class_teachers` (see [Class teachers](#class-teachers)). `mst_staff.class_teacher_class_id` / `class_teacher_section_id` still hold the first of them, for older screens.

### Fields

| Field | Required on save | Rules |
|---|---|---|
| `role` | Yes | `teacher`, `classTeacher`, `admin` or `principal` (case-insensitive) |
| `first_name` | Yes | 2–100 characters: letters, spaces, `. ' -` |
| `last_name` | No | 1–100 characters: letters, spaces, `. ' -` |
| `gender` | Yes | `Male`, `Female`, `Other` |
| `dob` | Yes | `YYYY-MM-DD`; 18–70 years old |
| `blood_group` | No | `A+ A- B+ B- AB+ AB- O+ O-` |
| `marital_status` | Yes | `Single`, `Married`, `Divorced`, `Widowed` |
| `phone_no` | Yes | Indian mobile (10 digits starting 6–9; `+91` / `0` prefix allowed) |
| `alt_phone_no` | No | Indian mobile, different from `phone_no` |
| `email_id` | Yes | Unique per school. Login details are sent here |
| `aadhar_no` | Yes | 12 digits with a valid check digit. Unique per school. Returned masked |
| `pan_no` | No | e.g. `ABCDE1234F`, saved in uppercase. Returned masked |
| `qualification` | Yes | 2–150 characters |
| `experience_years` | No | 0–60 (default 0) |
| `salary` | No | Monthly, 0–99999999.99, at most 2 decimals |
| `department_id` | No | Active department of the school |
| `teacher_role_id` | No | Designation: an active teacher role of the school (this is not the login role) |
| `joining_date` | Yes | `YYYY-MM-DD`; on or after the 18th birthday, at most 1 year ahead |
| `address`, `state_id`, `district_id`, `city_id`, `pin_code` | Yes | Same rules as for students |
| `class_teacher_classes` | No | This year's classes: `[{ "class_id": 3, "section_id": 7 }, { "class_id": 4 }]`, at most 50. `teacher` / `classTeacher` only. `section_id` is required when the class has sections. A class that already has a class teacher returns 409 (change it with [`PUT /assignClassTeacher`](#put-assignclassteacher)). **The login role follows it:** with classes the staff member is saved as `classTeacher`, without as `teacher` |
| `class_teacher_of` | No | Older single form of the above: `{ "class_id": 3, "section_id": 7 }`. Don't send both |
| `subject_mappings` | No | `[{ "class_id": 3, "section_id": 7, "subject_id": 2 }, ...]`, at most 100 entries. `teacher` / `classTeacher` only (`admin` and `principal` get 400). Leave out `section_id` to cover every section. Class, section and subject must be active records of the school, and the section must belong to the class |
| `photo` (file) | No | PNG or JPG, max `MAX_STAFF_PHOTO_SIZE_MB` (2 MB). Multipart only |

When the body is multipart, send `class_teacher_classes` (or `class_teacher_of`) and `subject_mappings` as JSON text.

### POST /saveStaffDetails

```bash
curl -X POST http://localhost:5000/api/v1/saveStaffDetails \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{
    "role": "classTeacher", "first_name": "Anitha", "last_name": "Reddy", "gender": "Female",
    "dob": "1988-04-12", "marital_status": "Married", "phone_no": "9876501234",
    "email_id": "anitha@example.com", "aadhar_no": "234567890124", "pan_no": "ABCDE1234F",
    "qualification": "M.Sc, B.Ed", "experience_years": 8, "salary": 45000,
    "department_id": 2, "teacher_role_id": 1, "joining_date": "2024-06-01",
    "address": "4-12 Gandhi Nagar, Guntur", "state_id": 2, "district_id": 19, "city_id": 147, "pin_code": "522002",
    "class_teacher_of": { "class_id": 3, "section_id": 7 },
    "subject_mappings": [ { "class_id": 3, "section_id": 7, "subject_id": 2 }, { "class_id": 4, "subject_id": 2 } ]
  }'
```

The same request with a photo (multipart):

```bash
curl -X POST http://localhost:5000/api/v1/saveStaffDetails \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -F role=teacher -F first_name=Anitha -F gender=Female -F dob=1988-04-12 -F marital_status=Married \
  -F phone_no=9876501234 -F email_id=anitha@example.com -F aadhar_no=234567890124 \
  -F "qualification=M.Sc, B.Ed" -F joining_date=2024-06-01 -F "address=4-12 Gandhi Nagar, Guntur" \
  -F state_id=2 -F district_id=19 -F city_id=147 -F pin_code=522002 \
  -F 'subject_mappings=[{"class_id":3,"section_id":7,"subject_id":2}]' \
  -F photo=@/path/to/photo.jpg
```

**What happens:**

1. The caller must be allowed to give `role` (see the table above).
2. Location, department, designation, classes, sections and subjects are checked. Aadhaar and email must be new in the school, and the class teacher slot must be free.
3. In one transaction (with the school row locked, so employee numbers never collide): the login (`user_id` = `employee_no`, role = `role`, must change the password at first login), the staff row and the subject mappings are saved.
4. The login details are emailed to `email_id`.

**201 Created.** `data.staff` has the same shape as [GET /getStaffDetails/:id](#get-getstaffdetailsid), plus:

```json
"login": { "id": 41, "user_id": "HPS001SF0001", "role": "classTeacher", "status": "Active", "email_sent": true }
```

When the email fails, `email_sent` is `false` and `temporary_password` is included so it can be passed on manually.

### GET /getStaffDetails

Query parameters (all optional):

- `page` (default `1`) and `limit` (default `20`, max `100`)
- `search`: partial match on first or last name, `employee_no`, `phone_no` or `email_id`
- `role`
- `department_id`
- `class_id`: staff who are class teacher of this class or teach a subject in it
- `status` (`Active` / `Inactive`)

Results are newest first.

```json
{ "success": true, "message": "Staff fetched successfully",
  "data": { "staff": [ { "...": "same shape as /getStaffDetails/:id" } ],
            "pagination": { "page": 1, "limit": 20, "total_records": 1, "total_pages": 1 } } }
```

### GET /getStaffDetails/:id

```json
{
  "staff_id": 5, "employee_no": "HPS001SF0001", "school_id": 1, "role": "classTeacher",
  "first_name": "Anitha", "last_name": "Reddy", "full_name": "Anitha Reddy",
  "gender": "Female", "dob": "1988-04-12", "blood_group": null, "marital_status": "Married",
  "phone_no": "9876501234", "alt_phone_no": null, "email_id": "anitha@example.com",
  "aadhar_no": "XXXXXXXX0124", "pan_no": "XXXXXX234F",
  "qualification": "M.Sc, B.Ed", "experience_years": 8, "salary": 45000,
  "department_id": 2, "department_name": "Science", "teacher_role_id": 1, "designation": "Senior Teacher",
  "joining_date": "2024-06-01", "address": "4-12 Gandhi Nagar, Guntur",
  "state_id": 2, "state_name": "Andhra Pradesh", "district_id": 19, "district_name": "Guntur",
  "city_id": 147, "city_name": "Guntur", "pin_code": "522002",
  "photo_path": "staff-photos/2026/12/....jpg",
  "class_teacher_of": { "class_id": 3, "class_name": "5", "section_id": 7, "section_name": "A" },
  "class_teacher_classes": [ { "class_id": 3, "class_name": "5", "section_id": 7, "section_name": "A", "label": "5-A" } ],
  "subject_mappings": [
    { "mapping_id": 1, "class_id": 3, "class_name": "5", "section_id": 7, "section_name": "A",
      "subject_id": 2, "subject_name": "Mathematics", "subject_code": "MAT-101" }
  ],
  "login": { "id": 41, "user_id": "HPS001SF0001", "status": "Active", "isemailsent": true, "lastlogin": null },
  "status": "Active", "created_by": 2, "created_on": "...", "updated_by": 2, "updated_on": "..."
}
```

`photo_path` is a private storage key, not a public URL. A staff member of another school returns 404.

### PUT /updateStaffDetails/:id

Partial update. Send only what changes, as JSON or as multipart with an optional `photo`. Every save field can be sent, plus `status` (`Active` / `Inactive`).

- To clear an optional field, send `null` (or `"null"` in multipart). This works for `last_name`, `blood_group`, `alt_phone_no`, `pan_no`, `salary`, `department_id`, `teacher_role_id`, `class_teacher_classes` and `class_teacher_of`.
- `class_teacher_classes` replaces this year's whole list (`[]` or `null` removes every class) and switches the login between `teacher` and `classTeacher`.
- `subject_mappings` replaces the whole list. `[]` removes every mapping.
- A changed `role` also changes the login's role. Moving to `admin` or `principal` clears the class-teacher classes and `subject_mappings` automatically. Between `teacher` and `classTeacher` the role is set by the classes, not by `role`. `Inactive` also releases the classes (sending classes together with `Inactive` returns 400).
- Name and email changes are copied to the login. `Inactive` blocks the login and `Active` restores it (a login on `Hold` stays on `Hold`).
- A new photo replaces the old one, and the old file is deleted after the save.

```bash
curl -X PUT http://localhost:5000/api/v1/updateStaffDetails/5 \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{ "salary": 48000, "subject_mappings": [ { "class_id": 3, "section_id": 8, "subject_id": 2 } ] }'
```

**200** returns `{ "staff": { ... }, "changed_fields": ["salary", "subject_mappings"] }`. When nothing differs from what is stored, the message is `Nothing changed` and `changed_fields` is empty.

### POST /bulkUploadStaff, GET /downloadStaffTemplate

The template (`staff_bulk_upload_template.xlsx`) has one column per save field, except `photo`, `class_teacher_of` and `subject_mappings`. Set those afterwards with `PUT /updateStaffDetails/:id`. Department and designation are given by name (`department_name`, `designation`) rather than id.

**Body:** `multipart/form-data` with one field `file` (`.xlsx`, max `MAX_BULK_FILE_SIZE_MB`). At most `MAX_STAFF_BULK_ROWS` rows (default **200**).

The upload is all or nothing. Every row is checked first: field rules, roles the uploader may give, Aadhaar or email repeated in the file or already in the school, and unknown department, designation or location. If any row fails, nothing is saved and every error is listed by row (`row 5.email_id`). Otherwise all rows are saved in one transaction, and login emails are sent in the background after the response.

```bash
curl -X POST http://localhost:5000/api/v1/bulkUploadStaff \
  -H "Authorization: Bearer <token>" -H "school_id: 1" -H "school_code: HPS001" \
  -F file=@staff_bulk_upload_template.xlsx
```

**201** returns `{ "inserted_count": 2, "emails": "...", "staff": [ { "row": 2, "staff_id": 6, "employee_no": "HPS001SF0002", "role": "teacher", "user_id": "HPS001SF0002", ... } ] }`

### Errors

| Status | When |
|---|---|
| 400 | Validation failed (every field listed). This includes a role that doesn't allow class or subject mappings, an inactive or other school's department, class, section or subject, and a section that doesn't belong to its class |
| 401 | No or invalid token |
| 403 | Role not allowed, header school isn't the caller's own, a principal managing an admin or principal, or changing your own role or status |
| 404 | `staff_id` not in this school |
| 409 | Aadhaar or email already used by a staff member of the school, or the class / section already has an Active class teacher |

Failed login emails can be re-sent with [POST /resendLoginDetails](#post-resendlogindetails) using the `employee_no`, subject to the same role rules.

---

## GET /health

Checks that the server and database are up. No auth. Note this is at the root, not under `/api/v1`.

```bash
curl http://localhost:5000/health
```

**200 OK** (or **503** with `"database": "down"`)

```json
{
  "success": true,
  "message": "OK",
  "data": { "environment": "development", "uptime": 12.3, "timestamp": "2026-11-26T07:54:25.851Z", "database": "up" }
}
```

---

## Uploaded files

Logos are served at `GET /uploads/<key>`, e.g. `http://localhost:5000/uploads/logos/<uuid>.png`. No auth is needed. Only `logos/` is public. Student Aadhaar copies (`student-aadhaar/`) and photos (`student-photos/`) are private and return 404 at that URL. When storage moves to S3, only `src/services/storage.service.ts` changes. The stored keys stay the same.

---

## Status codes

| Code | Meaning |
|---|---|
| 200 | OK |
| 201 | Created |
| 400 | Validation failed or malformed JSON |
| 401 | Not logged in, or token invalid or expired |
| 403 | Logged in but not allowed, or a password change is required (`PASSWORD_CHANGE_REQUIRED`) |
| 404 | Route not found |
| 409 | Duplicate value |# School Management API

Base URL: `http://localhost:5000/api/v1`

All responses are JSON in one of two shapes:

```json
{ "success": true,  "message": "...", "data": { } }
{ "success": false, "message": "...", "errors": [ { "field": "...", "message": "..." } ] }
```

`errors` appears only on validation and conflict errors, listing every invalid field at once.

## Contents

- [Authentication](#authentication)
- [POST /auth/login](#post-authlogin)
- [POST /auth/change-password](#post-authchange-password)
- [POST /schoolRegistration](#post-schoolregistration)
- [POST /saveStudentDetails](#post-savestudentdetails)
- [GET /getStudentDetails](#get-getstudentdetails)
- [PUT /updateStudentDetails/:id](#put-updatestudentdetailsid)
- [Classes and sections](#classes-and-sections)
- [Locations: GET /states, GET /districts, GET /cities](#locations)
- [GET /health](#get-health)
- [Uploaded files](#uploaded-files)
- [Status codes](#status-codes)
- [Roles](#roles)

---

## Authentication

Protected endpoints need a JWT from [`POST /auth/login`](#post-authlogin), sent as:

```
Authorization: Bearer <token>
```

### Forced password change

Users created with a generated password (school admins from `/schoolRegistration`, parents from `/saveStudentDetails`) start with `ischangepassword = false`, meaning they haven't changed it yet. While it is `false`:

- `POST /auth/login` still works and returns `ischangepassword: false`.
- `POST /auth/change-password` is the **only** protected endpoint they can call.
- Every other protected endpoint returns:

```json
{
  "success": false,
  "message": "You must change your password before continuing",
  "errors": { "code": "PASSWORD_CHANGE_REQUIRED", "action": "POST /api/v1/auth/change-password" }
}
```

Recommended client flow: after login, if `data.ischangepassword` is `false`, show the change-password screen. Then use the **new token** from the change-password response.

After a successful change it becomes `true` and stays `true`. The super admin created by `npm run migrate` starts with `ischangepassword = true`, because its password comes from `.env`.

### Token lifetime

Tokens are valid for **1 hour** (`JWT_EXPIRES_IN`). After that the API returns `401 Token expired, please log in again`, and the client must log in again. There is no refresh token.

Token claims:

| Claim | Type | Description |
|---|---|---|
| `id` | number | `mst_users.id` |
| `user_id` | string | Login ID |
| `name` | string | User's name |
| `role_id` | number | `mst_roles.role_id` |
| `school_id` | number \| null | `null` for the super admin |
| `ischangepassword` | boolean | `true` once the user has changed their password. `false` means only `/auth/change-password` is allowed |
| `iat`, `exp` | number | Issued at / expires at (Unix seconds) |

---

## POST /auth/login

Logs a user in and returns a JWT.

**Auth:** none

**Body:** `application/json`

| Field | Type | Required | Rules |
|---|---|---|---|
| `user_id` | string | Yes | 1–100 characters |
| `password` | string | Yes | 1–255 characters |

**Example**

```bash
curl -X POST http://localhost:5000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"user_id": "NPS001AD5757", "password": "5Dsz*R8SB@"}'
```

**200 OK**

```json
{
  "success": true,
  "message": "Login successful. Please change your password to continue.",
  "data": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "ischangepassword": false,
    "user": {
      "id": 2,
      "user_id": "NPS001AD5757",
      "name": "Ravi Kumar",
      "role_id": 2,
      "role_name": "admin",
      "school_id": 1,
      "school_code": "NPS001",
      "ischangepassword": false
    }
  }
}
```

When `ischangepassword` is `true`, `message` is just `Login successful`. A successful login also updates `mst_users.lastlogin`.

**Errors**

| Status | When | `message` |
|---|---|---|
| 400 | Missing or invalid fields | `Validation failed` |
| 401 | Wrong user ID or password (the same message for both) | `Invalid user ID or password` |
| 403 | User is `InActive` or `Hold` | `Your account is Hold. Contact the administrator.` |
| 403 | The user's role or school is inactive | `Your school is inactive. Contact the administrator.` |

---

## POST /auth/change-password

Changes the logged-in user's password and sets `ischangepassword` to `true`.

**Auth:** Bearer token, any role. This endpoint also accepts users who still have `ischangepassword = false`.

**Body:** `application/json`

| Field | Type | Required | Rules |
|---|---|---|---|
| `current_password` | string | Yes | Must match the user's current password |
| `new_password` | string | Yes | 8–64 characters, with at least one uppercase letter, one lowercase letter, one digit and one special character. No spaces. Must differ from `current_password` |
| `confirm_password` | string | Yes | Must equal `new_password` |

**Example**

```bash
curl -X POST http://localhost:5000/api/v1/auth/change-password \
  -H "Authorization: Bearer <token from login>" \
  -H "Content-Type: application/json" \
  -d '{"current_password": "5Dsz*R8SB@", "new_password": "NewPass#2026", "confirm_password": "NewPass#2026"}'
```

**200 OK**

```json
{
  "success": true,
  "message": "Password changed successfully",
  "data": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "ischangepassword": true
  }
}
```

Use the returned token from now on. The old token still says `ischangepassword: false`, so it stays blocked from other endpoints until it expires.

**Errors**

| Status | When | Example |
|---|---|---|
| 400 | Missing fields, weak password, mismatch, or same as current | `confirm_password does not match new_password` |
| 400 | Wrong `current_password` | `{ "field": "current_password", "message": "current_password is incorrect" }` |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | User became inactive or on hold | `Your account is Hold. Contact the administrator.` |

---

## POST /schoolRegistration

Registers a school and creates its admin user. The admin's login details are emailed to `school_emailid`.

**Auth:** Bearer token. **Role:** `superAdmin` only.

**Body:** `multipart/form-data` (needed for the logo upload)

| Field | Type | Required | Rules |
|---|---|---|---|
| `school_name` | text | Yes | 2–200 characters |
| `founder_name` | text | Yes | 2–150 characters |
| `school_emailid` | text | Yes | Valid email, stored in lowercase. The admin's credentials are sent here |
| `founder_phone_no` | text | Yes | Indian mobile number: 10 digits starting with 6–9. `+91`, `91` or `0` prefixes, spaces and dashes are accepted. Stored as 10 digits |
| `address` | text | Yes | 5–500 characters |
| `state_id` | text | Yes | `mst_states.state_id` of an active state, from [`GET /states`](#get-states) |
| `district_id` | text | Yes | `mst_districts.district_id`, from [`GET /districts?state_id=`](#get-districtsstate_id). Must belong to `state_id` |
| `city_id` | text | Yes | `mst_citys.city_id`, from [`GET /cities?district_id=`](#get-citiesdistrict_id). Must belong to `district_id` |
| `pincode` | text | Yes | Indian PIN code: 6 digits, not starting with 0. Spaces are ignored |
| `banner_text_color` | text | Yes | Hex color, `#RGB` or `#RRGGBB` |
| `banner_background_color` | text | Yes | Hex color, `#RGB` or `#RRGGBB` |
| `logo` | file | Yes | PNG, JPG or JPEG, max 2 MB (`MAX_LOGO_SIZE_MB`). The file's content is checked, not just its name |
| `school_code` | text | No | 2–20 letters or digits, converted to uppercase. Must not already exist. Generated if empty |
| `school_reg_no` | text | No | Up to 100 characters |

Empty optional fields are treated as not sent.

### What happens

1. **Location.** The state, district and city must exist, be `Active` and belong together. This is checked before anything is saved.
2. **School code.** If `school_code` isn't sent, it's built from the initials of `school_name` plus the next free 3-digit number:

   | `school_name` | Existing codes | New code |
   |---|---|---|
   | Nethaji Public School | none | `NPS001` |
   | Nethaji Public School | `NPS001` | `NPS002` |
   | Narayana (one word) | none | `NAR001` (first 3 letters) |

3. **Logo.** Saved to `uploads/logos/<uuid>.<png|jpg>`. The database stores the key (`logos/<uuid>.png`). The response also gives a full `logo_url`.
4. **School and admin.** Created together in one transaction:
   - `user_id` = school code + `AD` + 4 random digits, e.g. `NPS001AD5757`
   - `role_id` = the `admin` role, `status` = `Active`
   - `name` = `founder_name`, `emailid` = `school_emailid`
   - `ischangepassword` = `false`, so the admin must change the password after first login
   - password: 10 random characters, stored as a bcrypt hash
   - `created_by` / `updated_by` on the school = the super admin's `id`
5. **Email.** The `user_id` and password are emailed to `school_emailid`. If the email is sent, `mst_users.isemailsent` is set to `1`.

If any step before the email fails, nothing is saved and the uploaded logo is deleted.

**Example**

```bash
curl -X POST http://localhost:5000/api/v1/schoolRegistration \
  -H "Authorization: Bearer <superAdmin token>" \
  -F "school_name=Nethaji Public School" \
  -F "founder_name=Ravi Kumar" \
  -F "school_emailid=principal@nethajischool.in" \
  -F "founder_phone_no=+91 98765 43210" \
  -F "address=12 MG Road" \
  -F "state_id=2" \
  -F "district_id=19" \
  -F "city_id=147" \
  -F "pincode=520010" \
  -F "banner_text_color=#FFFFFF" \
  -F "banner_background_color=#1A2B3C" \
  -F "logo=@./logo.png"
```

In Postman: Body → **form-data**. Set `logo` to type **File** and every other field to **Text**.

**201 Created**

```json
{
  "success": true,
  "message": "School registered. Admin login details were emailed.",
  "data": {
    "school": {
      "school_id": 1,
      "school_code": "NPS001",
      "school_name": "Nethaji Public School",
      "logo": "logos/414aab8b-0381-4943-8719-bcb8f4f92a49.png",
      "logo_url": "http://localhost:5000/uploads/logos/414aab8b-0381-4943-8719-bcb8f4f92a49.png",
      "address": "12 MG Road",
      "state_id": 2,
      "state_name": "Andhra Pradesh",
      "district_id": 19,
      "district_name": "NTR",
      "city_id": 147,
      "city_name": "Vijayawada",
      "pincode": "520010",
      "school_reg_no": null,
      "banner_text_color": "#FFFFFF",
      "banner_background_color": "#1A2B3C",
      "school_emailid": "principal@nethajischool.in",
      "founder_name": "Ravi Kumar",
      "founder_phone_no": "9876543210",
      "status": "Active"
    },
    "admin": {
      "id": 2,
      "user_id": "NPS001AD5757",
      "role_id": 2,
      "status": "Active",
      "email_sent": true
    }
  }
}
```

**If the email could not be sent**, the school and admin are still created (status 201). The response then says so and includes the password, so the super admin can pass it on:

```json
{
  "success": true,
  "message": "School registered, but the email could not be sent. Share the temporary password manually.",
  "data": {
    "school": { "...": "..." },
    "admin": {
      "id": 2,
      "user_id": "NPS001AD5757",
      "role_id": 2,
      "status": "Active",
      "email_sent": false,
      "temporary_password": "5Dsz*R8SB@"
    }
  }
}
```

**Errors**

| Status | When | Example |
|---|---|---|
| 400 | Invalid fields or logo | see below |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | Logged-in user isn't a `superAdmin` | `You do not have permission to perform this action` |
| 403 | Logged-in user must change their password first | `You must change your password before continuing` |
| 400 | Unknown / inactive `state_id`, `district_id` or `city_id`, district not in the state, or city not in the district | `Validation failed` (`state_id` / `district_id` / `city_id`) |
| 409 | `school_code` was sent and already exists | `School code "NPS001" already exists` |

Example 400 response:

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [
    { "field": "school_emailid", "message": "school_emailid must be a valid email address" },
    { "field": "founder_phone_no", "message": "founder_phone_no must be a valid 10-digit mobile number" },
    { "field": "pincode", "message": "pincode must be a valid 6-digit PIN code" },
    { "field": "banner_text_color", "message": "banner_text_color must be a hex color like #FFFFFF or #FFF" },
    { "field": "logo", "message": "logo content is not a valid PNG or JPEG image" }
  ]
}
```

Logo error messages:

| Problem | `message` |
|---|---|
| No file sent | `logo is required (PNG, JPG or JPEG)` |
| Wrong type, e.g. GIF | `logo must be a PNG, JPG or JPEG image` |
| Renamed non-image | `logo content is not a valid PNG or JPEG image` |
| Larger than 2 MB | `File is too large (max 2 MB)` |

---

## POST /saveStudentDetails

Saves a student, generates their registration number and creates a parent login. The parent's login details are emailed to `email_id`.

**Auth:** Bearer token. **Roles:** `superAdmin` (any school), or `admin`, `principal`, `classTeacher` (own school only).

**Headers**

| Header | Required | Rules |
|---|---|---|
| `Authorization` | Yes | `Bearer <token>` |
| `school_id` | Yes | Must equal the logged-in user's `school_id` |
| `school_code` | Yes | Must be the code of that school (case-insensitive) |

> The header names contain underscores. nginx drops such headers by default, so set `underscores_in_headers on;` if the API runs behind nginx.

**Body:** `multipart/form-data` (needed for the file uploads). **Every field is mandatory.**

| Field | Type | Rules |
|---|---|---|
| `first_name` | text | 2–100 characters: letters, spaces and `.`, `'`, `-` |
| `st_dob` | text | Date `YYYY-MM-DD`. The student must be 2–25 years old |
| `gender` | text | `Male`, `Female` or `Other` (case-insensitive) |
| `blood_group` | text | `A+`, `A-`, `B+`, `B-`, `AB+`, `AB-`, `O+`, `O-` (case-insensitive) |
| `father_name` | text | 2–150 characters: letters, spaces and `.`, `'`, `-`. Also used as the parent login's `name` |
| `mother_name` | text | Same rules as `father_name` |
| `father_phone_no` | text | Indian mobile number: 10 digits starting with 6–9. `+91`, `91` or `0` prefixes, spaces and dashes are accepted. Stored as 10 digits |
| `mother_phone_no` | text | Same rules as `father_phone_no` |
| `email_id` | text | Valid email, stored in lowercase. The parent's login details are sent here |
| `st_addhar_no` | text | Aadhaar number: 12 digits, not starting with 0 or 1, with a valid check digit (Verhoeff). Spaces and dashes are ignored |
| `father_addhar_no` | text | Same rules. Must differ from the student's and mother's |
| `mother_addhar_no` | text | Same rules. Must differ from the student's and father's |
| `nationality` | text | 2–50 characters |
| `religion` | text | 2–50 characters |
| `caste` | text | 2–50 characters: letters, digits, spaces and `( ) . / -`, e.g. `BC-A` |
| `address` | text | 5–500 characters |
| `state_id` | text | `mst_states.state_id` of an active state |
| `district_id` | text | `mst_districts.district_id`. Must belong to `state_id` |
| `city_id` | text | `mst_citys.city_id`. Must belong to `district_id` |
| `pin_code` | text | Indian PIN code: 6 digits, not starting with 0. Spaces are ignored |
| `admission_date` | text | Date `YYYY-MM-DD`. Not in the future (India time) and after `st_dob` |
| `join_class` | text | 1–20 characters: letters, digits, spaces and `-`, e.g. `5`, `LKG` |
| `st_addhar` | file | Copy of the student's Aadhaar: PNG, JPG/JPEG or PDF, max 2 MB (`MAX_STUDENT_FILE_SIZE_MB`) |
| `st_photo` | file | Student photo: PNG or JPG/JPEG, max 2 MB (`MAX_STUDENT_FILE_SIZE_MB`) |

The file type is checked from the file's content, not its name or the client's content type. Fields such as `status`, `created_by` and `st_registration_no` are set by the server, and if sent they are ignored.

### What happens

1. **Checks.** The token's school must match the headers, and the school must exist and be `Active`. The state, district and city must exist and belong together.
2. **Duplicate check.** If the same school (`school_id` + `school_code`) already has a student with this `st_addhar_no`, nothing is saved and the API returns **409 Student already exists**.
3. **Files.** Saved to `uploads/student-aadhaar/<uuid>.<png|jpg|pdf>` and `uploads/student-photos/<uuid>.<png|jpg>`. The database stores the keys in `st_addhar_path` / `st_photo_path`. These files are **private**: they are not served under `/uploads`.
4. **Registration number.** `st_registration_no` = school code + `ST` + the school's next 4-digit number:

   | School code | Existing students | New number |
   |---|---|---|
   | `HPS001` | none | `HPS001ST0001` |
   | `HPS001` | `HPS001ST0001`, `HPS001ST0002` | `HPS001ST0003` |
   | `HPS001` | up to `HPS001ST9999` | `HPS001ST10000` |

   The school's row is locked while the number is chosen, so two saves at the same moment never get the same number.
5. **Student and parent login.** Created together in one transaction:
   - Student: `status` = `Active`, `created_by` / `updated_by` = the logged-in user's `id`
   - Parent in `mst_users`: `user_id` = `st_registration_no`, `role_id` = the `parent` role, `name` = `father_name`, `emailid` = `email_id`, `school_id` = the school, `status` = `Active`
   - Password: 10 random characters, stored as a bcrypt hash. `ischangepassword` = `false`, so the parent must change it after first login
6. **Email.** The `user_id` and password are emailed to `email_id`. If the email is sent, `mst_users.isemailsent` is set to `1`.

If any step before the email fails, nothing is saved and the uploaded files are deleted.

**Example**

```bash
curl -X POST http://localhost:5000/api/v1/saveStudentDetails \
  -H "Authorization: Bearer <admin / principal / classTeacher token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -F "first_name=Ravi" \
  -F "st_dob=2015-06-10" \
  -F "gender=Male" \
  -F "blood_group=B+" \
  -F "father_name=K. Suresh" \
  -F "mother_name=Lakshmi" \
  -F "father_phone_no=9876543210" \
  -F "mother_phone_no=+91 98765 43211" \
  -F "email_id=parent@example.com" \
  -F "st_addhar_no=2345 6789 0124" \
  -F "father_addhar_no=345678901238" \
  -F "mother_addhar_no=456789012341" \
  -F "nationality=Indian" \
  -F "religion=Hindu" \
  -F "caste=BC-A" \
  -F "address=12 MG Road, Vijayawada" \
  -F "state_id=2" \
  -F "district_id=19" \
  -F "city_id=147" \
  -F "pin_code=520010" \
  -F "admission_date=2026-06-01" \
  -F "join_class=5" \
  -F "st_addhar=@./aadhaar.pdf" \
  -F "st_photo=@./photo.png"
```

In Postman: Body → **form-data**. Set `st_addhar` and `st_photo` to type **File** and every other field to **Text**. Add `school_id` and `school_code` under **Headers**.

The IDs above are Andhra Pradesh (`state_id` 2), NTR district (19) and Vijayawada (147) on a database seeded by `npm run migrate`. Get real IDs from the [location endpoints](#locations), because they depend on insert order.

**201 Created**

```json
{
  "success": true,
  "message": "Student saved. Parent login details were emailed.",
  "data": {
    "student": {
      "id": 1,
      "st_registration_no": "HPS001ST0001",
      "school_id": 1,
      "school_code": "HPS001",
      "first_name": "Ravi",
      "st_dob": "2015-06-10",
      "gender": "Male",
      "blood_group": "B+",
      "parent_id": 1,
      "st_addhar_no": "XXXXXXXX0124",
      "nationality": "Indian",
      "religion": "Hindu",
      "caste": "BC-A",
      "state_id": 2,
      "district_id": 19,
      "city_id": 147,
      "pin_code": "520010",
      "admission_date": "2026-06-01",
      "join_class": "5",
      "st_addhar_path": "student-aadhaar/f3c4fb93-1e9d-4892-a3c3-54b671609152.pdf",
      "st_photo_path": "student-photos/4f35cdc1-7b9b-48f2-9ecb-e04f53896974.png",
      "status": "Active",
      "created_by": 2,
      "parent": {
        "parent_id": 1,
        "school_id": 1,
        "father_name": "K. Suresh",
        "mother_name": "Lakshmi",
        "father_ph_no": "9876543210",
        "mother_ph_no": "9876543211",
        "father_aadhar_no": "XXXXXXXX1238",
        "mother_aadhar_no": "XXXXXXXX2341",
        "address": "12 MG Road, Vijayawada",
        "emailid": "parent@example.com",
        "created_on": "2026-11-28T09:45:03.000Z",
        "updated_on": "2026-11-28T09:45:03.000Z"
      }
    },
    "parent": {
      "id": 3,
      "user_id": "HPS001ST0001",
      "role_id": 5,
      "status": "Active",
      "email_sent": true
    }
  }
}
```

Aadhaar numbers are always returned masked (only the last 4 digits are shown).

**If the email could not be sent**, the student and parent login are still created (status 201). The response then says so and includes the password, so staff can pass it on:

```json
{
  "success": true,
  "message": "Student saved, but the email could not be sent. Share the temporary password manually.",
  "data": {
    "student": { "...": "..." },
    "parent": {
      "id": 3,
      "user_id": "HPS001ST0001",
      "role_id": 5,
      "status": "Active",
      "email_sent": false,
      "temporary_password": "9i2*?D2Faw"
    }
  }
}
```

**Errors**

| Status | When | `message` |
|---|---|---|
| 400 | Missing or invalid headers, fields or files | `Validation failed` (see below) |
| 400 | `school_id` and `school_code` don't belong to the same school | `Validation failed` (`headers.school_code`) |
| 400 | District not in the state, or city not in the district | `Validation failed` (`district_id` / `city_id`) |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | User's role isn't `superAdmin`, `admin`, `principal` or `classTeacher` | `You do not have permission to perform this action` |
| 403 | `school_id` header isn't the user's own school (not checked for `superAdmin`) | `You can only access students of your own school` |
| 403 | The school is inactive | `This school is inactive` |
| 403 | User must change their password first | `You must change your password before continuing` |
| 409 | A student with this `st_addhar_no` already exists in the school | `Student already exists` |

Example 400 response:

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [
    { "field": "headers.school_id", "message": "school_id header is required" },
    { "field": "st_addhar_no", "message": "st_addhar_no is not a valid Aadhaar number (check digit mismatch)" },
    { "field": "father_addhar_no", "message": "father_addhar_no must be different from st_addhar_no" },
    { "field": "admission_date", "message": "admission_date cannot be in the future" },
    { "field": "st_photo", "message": "st_photo must be a PNG, JPG/JPEG file" }
  ]
}
```

Example 409 response:

```json
{
  "success": false,
  "message": "Student already exists",
  "errors": [
    { "field": "st_addhar_no", "message": "A student with this Aadhaar number already exists in this school" }
  ]
}
```

File error messages:

| Problem | `message` |
|---|---|
| No file sent | `st_addhar is required (PNG, JPG/JPEG, PDF)` / `st_photo is required (PNG, JPG/JPEG)` |
| Wrong type, or a renamed file | `st_addhar must be a PNG, JPG/JPEG, PDF file` / `st_photo must be a PNG, JPG/JPEG file` |
| Larger than 2 MB | `File is too large (max 2 MB)` |
| A file field other than `st_addhar` / `st_photo`, or more than one file per field | `Too many files` or `Unexpected file field "<name>". Allowed: st_addhar, st_photo (one each)` |

---

## GET /getStudentDetails

Lists the students of one school, one page at a time, newest first.

**Auth:** Bearer token. **Roles:** `superAdmin` (any school), or `admin`, `principal`, `classTeacher`, `teacher` (own school only).

**Headers**

| Header | Required | Rules |
|---|---|---|
| `Authorization` | Yes | `Bearer <token>` |
| `school_id` | Yes | Must equal the logged-in user's `school_id` |
| `school_code` | Yes | Must be the code of that school (case-insensitive) |

**Query parameters** (all optional)

| Parameter | Default | Rules |
|---|---|---|
| `page` | `1` | Positive whole number |
| `limit` | `20` | Positive whole number, at most `100` |
| `search` | none | Up to 100 characters. Partial, case-insensitive match on the student's `first_name` or `st_registration_no`, or the parent's `father_name`, `mother_name` or `father_ph_no` |
| `join_class` | none | Exact class, e.g. `5`, `LKG` |
| `status` | none | `Active` or `Inactive` (case-insensitive). If not sent, both are returned |

Empty values (`?search=`) are treated as not sent.

**Example**

```bash
curl "http://localhost:5000/api/v1/getStudentDetails?page=1&limit=20&join_class=5&search=ravi" \
  -H "Authorization: Bearer <admin / principal / classTeacher / teacher token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001"
```

In Postman: put `page`, `limit` and the filters under **Params**, and `school_id` and `school_code` under **Headers**.

**200 OK**

```json
{
  "success": true,
  "message": "Students fetched successfully",
  "data": {
    "students": [
      {
        "id": 1,
        "st_registration_no": "HPS001ST0001",
        "school_id": 1,
        "school_code": "HPS001",
        "first_name": "Ravi",
        "st_dob": "2015-06-10",
        "gender": "Male",
        "blood_group": "B+",
        "parent_id": 1,
        "st_addhar_no": "XXXXXXXX0124",
        "nationality": "Indian",
        "religion": "Hindu",
        "caste": "BC-A",
        "state_id": 2,
        "district_id": 19,
        "city_id": 147,
        "pin_code": "520010",
        "admission_date": "2026-06-01",
        "join_class": "5",
        "st_addhar_path": "student-aadhaar/f3c4fb93-1e9d-4892-a3c3-54b671609152.pdf",
        "st_photo_path": "student-photos/4f35cdc1-7b9b-48f2-9ecb-e04f53896974.png",
        "status": "Active",
        "created_by": 2,
        "state_name": "Andhra Pradesh",
        "district_name": "NTR",
        "city_name": "Vijayawada",
        "created_on": "2026-11-28T09:45:03.000Z",
        "updated_on": "2026-11-28T09:45:03.000Z",
        "parent": {
          "parent_id": 1,
          "school_id": 1,
          "father_name": "K. Suresh",
          "mother_name": "Lakshmi",
          "father_ph_no": "9876543210",
          "mother_ph_no": "9876543211",
          "father_aadhar_no": "XXXXXXXX1238",
          "mother_aadhar_no": "XXXXXXXX2341",
          "address": "12 MG Road, Vijayawada",
          "emailid": "parent@example.com",
          "created_on": "2026-11-28T09:45:03.000Z",
          "updated_on": "2026-11-28T09:45:03.000Z"
        }
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total_records": 1,
      "total_pages": 1
    }
  }
}
```

Each student is joined with its `mst_parent` row (`parent_id`), returned as the nested `parent` object (same shape as `GET /getParentDetails`). Siblings show the same `parent`. Aadhaar numbers are masked.

- Each student has the same fields as the [`/saveStudentDetails`](#post-savestudentdetails) response, plus `state_name`, `district_name`, `city_name`, `created_on` and `updated_on`.
- Aadhaar numbers are always masked (only the last 4 digits are shown).
- `st_addhar_path` and `st_photo_path` are storage keys. The files are private and can't be opened by URL.
- Students are sorted by `created_on`, newest first.

**No matching students:** status 200 with `message` `No students found`, an empty `students` array and `total_records: 0`, `total_pages: 0`. A `page` past the last page also returns an empty `students` array, with the real `total_records` and `total_pages`.

**Errors**

| Status | When | `message` |
|---|---|---|
| 400 | Missing headers, or invalid `page` / `limit` / `status` | `Validation failed` (see below) |
| 400 | `school_id` and `school_code` don't belong to the same school | `Validation failed` (`headers.school_code`) |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | User's role isn't `superAdmin`, `admin`, `principal`, `classTeacher` or `teacher` (e.g. `parent`) | `You do not have permission to perform this action` |
| 403 | `school_id` header isn't the user's own school (not checked for `superAdmin`) | `You can only access students of your own school` |
| 403 | The school is inactive | `This school is inactive` |
| 403 | User must change their password first | `You must change your password before continuing` |

Example 400 response:

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [
    { "field": "headers.school_id", "message": "school_id header is required" },
    { "field": "headers.school_code", "message": "school_code header is required" },
    { "field": "page", "message": "page must be a positive whole number" },
    { "field": "limit", "message": "limit must be at most 100" }
  ]
}
```

---

## PUT /updateStudentDetails/:id

Edits a student. **Only the fields and files you send are changed**; everything else stays as it is.

**Auth:** Bearer token. **Roles:** `superAdmin` (any school), or `admin`, `principal`, `classTeacher` (own school only).

**Headers:** the same as [`/saveStudentDetails`](#post-savestudentdetails): `Authorization`, `school_id`, `school_code`. The student must belong to that school.

**Path parameter**

| Parameter | Rules |
|---|---|
| `id` | The student's `id` (from `/saveStudentDetails` or `/getStudentDetails`). Positive whole number |

**Body:** `multipart/form-data` (needed when sending files) or `application/json` (text fields only).

Every field from [`/saveStudentDetails`](#post-savestudentdetails) can be sent, with the same rules, and all are optional. These can also be sent:

| Field | Rules |
|---|---|
| `status` | `Active` or `Inactive` (case-insensitive). The parent login follows it (see below) |
| `st_addhar` | File, optional. Replaces the stored Aadhaar copy (PNG, JPG/JPEG or PDF, max 2 MB) |
| `st_photo` | File, optional. Replaces the stored photo (PNG or JPG/JPEG, max 2 MB) |

- Empty values (`first_name=` in a form) are treated as **not sent**, so a form can leave a field blank to keep the stored value. A field can't be cleared, because every stored field is mandatory.
- `school_id`, `school_code` and `st_registration_no` can't be changed. `id`, `created_by` and unknown fields are ignored.
- At least one field or file must be sent.

### What happens

1. **Checks.** The token's school must match the headers (any school for `superAdmin`). The student must exist in that school.
2. **Rules on the edited record.** Sent values are merged with the stored ones, and the cross-field rules are checked only for what this edit touches:
   - If `st_dob` or `admission_date` changes: the student must be 2–25 years old, `admission_date` must not be in the future, and it must be after `st_dob`.
   - If any Aadhaar number changes: the student's, father's and mother's numbers must all differ, and `st_addhar_no` must not belong to another student of the school (**409**).
   - If `state_id`, `district_id` or `city_id` changes: the three must still belong together. When moving to another district, send the new `city_id` too.
3. **Files.** A sent file is stored under a new key. The old file is deleted only after the change is saved.
4. **Save.** The student row is updated in one transaction, with `updated_by` set to the logged-in user's `id` and `updated_on` set to now.
5. **Parent login.** The parent's `mst_users` row (`user_id` = `st_registration_no`) is updated in the same transaction:
   - If `father_name` or `email_id` changes, it gets the new `name` / `emailid`. The password is not changed and no email is sent.
   - If `status` changes, the login follows it:

     | Student `status` set to | Parent login (`mst_users.status`) |
     |---|---|
     | `Inactive` | `Active` → `InActive`. The parent can no longer log in (`403 Your account is InActive. Contact the administrator.`) |
     | `Active` | `InActive` → `Active`. The parent can log in again |

     A login on `Hold` is never changed by this, so a hold set on purpose stays until someone lifts it.

If sent values equal the stored ones, nothing is written and the response says `Nothing changed`.

**Example** (change class and photo)

```bash
curl -X PUT http://localhost:5000/api/v1/updateStudentDetails/1 \
  -H "Authorization: Bearer <superAdmin / admin / principal / classTeacher token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -F "join_class=6" \
  -F "st_photo=@./new-photo.png"
```

**Example** (text fields only, JSON)

```bash
curl -X PUT http://localhost:5000/api/v1/updateStudentDetails/1 \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"father_name": "K. Suresh Babu", "email_id": "parent.new@example.com", "status": "Inactive"}'
```

In Postman: method **PUT**, Body → **form-data** (or **raw → JSON** without files). Add `school_id` and `school_code` under **Headers**.

**200 OK**

```json
{
  "success": true,
  "message": "Student updated successfully",
  "data": {
    "student": {
      "id": 1,
      "st_registration_no": "HPS001ST0001",
      "school_id": 1,
      "school_code": "HPS001",
      "first_name": "Ravi",
      "join_class": "6",
      "st_addhar_no": "XXXXXXXX0124",
      "st_photo_path": "student-photos/600599f7-e597-436d-b56f-6339b7f187a9.png",
      "status": "Active",
      "created_by": 2,
      "parent": {
        "parent_id": 1,
        "father_name": "K. Suresh Babu",
        "emailid": "parent.new@example.com",
        "...": "all other mst_parent fields, as in /saveStudentDetails"
      },
      "updated_by": 2,
      "updated_on": "2026-11-28T10:05:12.000Z",
      "...": "all other student fields, as in /saveStudentDetails"
    },
    "changed_fields": ["join_class", "st_photo_path"]
  }
}
```

- `student` is the whole record after the edit, in the same shape as the `/saveStudentDetails` response plus `updated_by` and `updated_on`. Parent fields (`father_*`, `mother_*`, `address`, `email_id`) are returned with their new values in the nested `student.parent` object, under its column names (`father_ph_no`, `emailid`, ...). Aadhaar numbers are masked.
- `changed_fields` lists what actually changed. When it is empty, `message` is `Nothing changed`.

**Errors**

| Status | When | `message` |
|---|---|---|
| 400 | Invalid `id`, headers, field values or files | `Validation failed` (see below) |
| 400 | Nothing sent (or only empty values) | `Validation failed`: `{ "field": "body", "message": "Send at least one field or file to change" }` |
| 400 | The edit breaks a cross-field rule (dates, Aadhaar numbers, state / district / city) | `Validation failed` |
| 400 | `school_id` and `school_code` don't belong to the same school | `Validation failed` (`headers.school_code`) |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | User's role isn't `superAdmin`, `admin`, `principal` or `classTeacher` | `You do not have permission to perform this action` |
| 403 | `school_id` header isn't the user's own school (not checked for `superAdmin`) | `You can only access students of your own school` |
| 403 | The school is inactive | `This school is inactive` |
| 403 | User must change their password first | `You must change your password before continuing` |
| 404 | No student with that `id` in the header school | `Student 999 not found in this school` |
| 409 | The new `st_addhar_no` belongs to another student of the school | `Student already exists` |

Example 400 response:

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [
    { "field": "gender", "message": "gender must be one of: Male, Female, Other" },
    { "field": "pin_code", "message": "pin_code must be a valid 6-digit PIN code" },
    { "field": "status", "message": "status must be one of: Active, Inactive" }
  ]
}
```

---

## Classes and sections

A school's classes (`mst_schl_classes`) and the sections of each class (`mst_schl_class_sections`).

All eight endpoints:

- **Auth:** Bearer token. **Roles:** `superAdmin` (any school), or `admin`, `principal` (own school only).
- **Headers:** `Authorization`, `school_id`, `school_code`, the same as [`/saveStudentDetails`](#post-savestudentdetails).
- **Body:** `application/json`.
- **Delete is a soft delete:** the row's `status` becomes `InActive`; nothing is removed. Inactive classes and sections are no longer listed and can't be updated or deleted again (404).
- **Names are unique among Active rows**, ignoring case: a school can't have two Active classes named `LKG` / `lkg`, and a class can't have two Active sections named `A`. A deleted name can be created again.
- Names may contain letters, digits, spaces and `. ( ) -`. Extra spaces are removed (`"  Class   2 "` → `Class 2`). Class names are up to 50 characters, section names up to 20.

**Columns returned** for every class / section:

| Column | Meaning |
|---|---|
| `class_id` / `section_id` | Generated id |
| `school_id` (class) / `class_id` (section) | Owner. Sections also return `class_name` |
| `class_name` / `section_name` | |
| `status` | `Active` or `InActive` |
| `created_on`, `modified_on` | When it was created / last changed (UTC) |
| `created_at`, `modified_at` | Who created / last changed it: `mst_users.id`. `modified_at` is `null` until the first change |

### POST /createClasses

Creates one class, or several in one request. Either all are created or none are.

| Field | Type | Rules |
|---|---|---|
| `class_name` | string | One class. Send this **or** `class_names` |
| `class_names` | string[] | Up to 50 classes. No name twice in the list |

```bash
curl -X POST http://localhost:5000/api/v1/createClasses \
  -H "Authorization: Bearer <admin / principal / superAdmin token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"class_names": ["LKG", "UKG", "1"]}'
```

**201 Created**: `data` is the list of created classes (always a list, even for one).

```json
{
  "success": true,
  "message": "3 classes created",
  "data": [
    {
      "class_id": 1,
      "school_id": 1,
      "class_name": "LKG",
      "status": "Active",
      "created_on": "2026-11-29T11:10:14.000Z",
      "modified_on": "2026-11-29T11:10:14.000Z",
      "created_at": 2,
      "modified_at": null
    }
  ]
}
```

With `class_name`, `message` is `Class created`.

**409** when a name already belongs to an Active class. Every clashing name is listed, by its position in `class_names`:

```json
{
  "success": false,
  "message": "Class already exists",
  "errors": [
    { "field": "class_names.0", "message": "Class \"lkg\" already exists in this school" },
    { "field": "class_names.2", "message": "Class \"ukg\" already exists in this school" }
  ]
}
```

### GET /getClasses

Lists the **Active** classes of the header school, in the order they were created. No body or query parameters.

```bash
curl http://localhost:5000/api/v1/getClasses \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001"
```

**200 OK**: `data` is a list of classes. With no classes, `data` is `[]` and `message` is `No classes found`.

### PUT /updateClass/:class_id

Renames a class. **Only `class_name` can be changed**; any other field sent (`status`, `school_id`…) is ignored.

| Field | Type | Rules |
|---|---|---|
| `class_name` | string | Required. Must not be the name of another Active class of the school |

```bash
curl -X PUT http://localhost:5000/api/v1/updateClass/3 \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"class_name": "Class 1"}'
```

**200 OK**: `data` is the class after the change, with `modified_on` / `modified_at` updated. If the name is the same as before, nothing is written and `message` is `Nothing changed`.

### DELETE /deleteClass/:class_id

Sets the class **and all its Active sections** to `InActive`, in one transaction. No body.

```bash
curl -X DELETE http://localhost:5000/api/v1/deleteClass/3 \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001"
```

**200 OK**

```json
{
  "success": true,
  "message": "Class deleted (set to InActive)",
  "data": {
    "class": { "class_id": 3, "class_name": "Class 1", "status": "InActive", "...": "..." },
    "sections_deactivated": 2
  }
}
```

### POST /createSections

Adds one section, or several, to an Active class of the header school.

| Field | Type | Rules |
|---|---|---|
| `class_id` | number | Required. An Active class of the school |
| `section_name` | string | One section. Send this **or** `section_names` |
| `section_names` | string[] | Up to 50 sections. No name twice in the list |

```bash
curl -X POST http://localhost:5000/api/v1/createSections \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"class_id": 1, "section_names": ["A", "B", "C"]}'
```

**201 Created**: `data` is the list of created sections.

```json
{
  "success": true,
  "message": "3 sections created",
  "data": [
    {
      "section_id": 1,
      "class_id": 1,
      "class_name": "LKG",
      "section_name": "A",
      "status": "Active",
      "created_on": "2026-11-29T11:10:14.000Z",
      "modified_on": "2026-11-29T11:10:14.000Z",
      "created_at": 2,
      "modified_at": null
    }
  ]
}
```

**409** `Section already exists` when a name already belongs to an Active section of that class, listed the same way as for classes. **404** `Class <id> not found` when the class doesn't exist, is InActive, or belongs to another school.

### GET /getSections

Lists **Active** sections of Active classes of the header school, ordered by class, then by creation.

| Query parameter | Required | Rules |
|---|---|---|
| `class_id` | No | Only this class's sections. Without it, every Active section of the school is listed |

```bash
curl "http://localhost:5000/api/v1/getSections?class_id=1" \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001"
```

**200 OK**: `data` is a list of sections, each with its `class_name`. With none, `data` is `[]` and `message` is `No sections found`. **404** `Class <id> not found` for an unknown or InActive `class_id`.

### PUT /updateSection/:section_id

Renames a section. **Only `section_name` can be changed.**

| Field | Type | Rules |
|---|---|---|
| `section_name` | string | Required. Must not be the name of another Active section of the same class |

```bash
curl -X PUT http://localhost:5000/api/v1/updateSection/3 \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001" \
  -H "Content-Type: application/json" \
  -d '{"section_name": "D"}'
```

**200 OK**: `data` is the section after the change, or `Nothing changed` if the name is the same.

### DELETE /deleteSection/:section_id

Sets the section to `InActive`. No body.

```bash
curl -X DELETE http://localhost:5000/api/v1/deleteSection/3 \
  -H "Authorization: Bearer <token>" \
  -H "school_id: 1" \
  -H "school_code: HPS001"
```

**200 OK**: `message` is `Section deleted (set to InActive)` and `data.section` is the section with `status: "InActive"`.

### Errors (all eight)

| Status | When | `message` |
|---|---|---|
| 400 | Missing headers, bad `class_id` / `section_id`, or invalid names | `Validation failed` (see below) |
| 400 | `school_id` and `school_code` don't belong to the same school | `Validation failed` (`headers.school_code`) |
| 401 | No token, invalid token or expired token | `Authorization token missing` |
| 403 | Role isn't `superAdmin`, `admin` or `principal` | `You do not have permission to perform this action` |
| 403 | `school_id` header isn't the user's own school (not checked for `superAdmin`) | `You can only manage classes of your own school` |
| 403 | The school is inactive | `This school is inactive` |
| 403 | User must change their password first | `You must change your password before continuing` |
| 404 | The class / section doesn't exist, is InActive, or belongs to another school | `Class 3 not found` / `Section 3 not found` |
| 409 | The name is already used by an Active class (school) or section (class) | `Class already exists` / `Section already exists` |

Example 400 response:

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [
    { "field": "class_names.2", "message": "class_names may contain only letters, digits, spaces and . ( ) -" },
    { "field": "class_name", "message": "Send either class_name or class_names, not both" },
    { "field": "class_names.1", "message": "\"4\" is listed more than once" }
  ]
}
```

---

## Locations

Dropdown data for forms such as [`/saveStudentDetails`](#post-savestudentdetails): load the states, then the districts of the chosen state, then the cities of the chosen district. The data is seeded by `npm run migrate`: 36 states / union territories, 784 districts and about 7,000 cities (see [`data/README.md`](../data/README.md)).

All three endpoints:

- **Auth:** none. These are open endpoints, so no token or school headers are needed.
- Send `Cache-Control: public, max-age=3600`, so browsers can reuse the lists for an hour.
- Return only `Active` rows, sorted by name.
- Return `data` as an array. There is no pagination (the largest district has 131 cities).

`lgd_code` is the state's or district's code in the government's Local Government Directory. Use `state_id` / `district_id` / `city_id` for everything in this API.

### GET /states

Lists all states and union territories.

**Example**

```bash
curl http://localhost:5000/api/v1/states
```

**200 OK**

```json
{
  "success": true,
  "message": "States fetched successfully",
  "data": [
    { "state_id": 1, "state_name": "Andaman and Nicobar Islands", "state_type": "UT", "lgd_code": 35 },
    { "state_id": 2, "state_name": "Andhra Pradesh", "state_type": "State", "lgd_code": 28 },
    { "state_id": 3, "state_name": "Arunachal Pradesh", "state_type": "State", "lgd_code": 12 }
  ]
}
```

`state_type` is `State` or `UT` (union territory).

### GET /districts?state_id=

Lists the districts of one state.

**Query parameters**

| Parameter | Required | Rules |
|---|---|---|
| `state_id` | Yes | Positive whole number, from [`GET /states`](#get-states) |

**Example**

```bash
curl "http://localhost:5000/api/v1/districts?state_id=2"
```

**200 OK**

```json
{
  "success": true,
  "message": "Districts fetched successfully",
  "data": [
    { "district_id": 4, "state_id": 2, "district_name": "Alluri Sitharama Raju", "lgd_code": 745 },
    { "district_id": 5, "state_id": 2, "district_name": "Anakapalli", "lgd_code": 744 },
    { "district_id": 19, "state_id": 2, "district_name": "NTR", "lgd_code": 749 }
  ]
}
```

### GET /cities?district_id=

Lists the cities (towns) of one district.

**Query parameters**

| Parameter | Required | Rules |
|---|---|---|
| `district_id` | Yes | Positive whole number, from [`GET /districts`](#get-districtsstate_id) |

**Example**

```bash
curl "http://localhost:5000/api/v1/cities?district_id=19"
```

**200 OK**

```json
{
  "success": true,
  "message": "Cities fetched successfully",
  "data": [
    { "city_id": 138, "state_id": 2, "district_id": 19, "city_name": "Guntupalle" },
    { "city_id": 139, "state_id": 2, "district_id": 19, "city_name": "Ibrahimpatnam" },
    { "city_id": 147, "state_id": 2, "district_id": 19, "city_name": "Vijayawada" }
  ]
}
```

### Errors (all three)

| Status | When | `message` |
|---|---|---|
| 400 | `state_id` / `district_id` missing or empty | `Validation failed`: `{ "field": "state_id", "message": "state_id is required" }` |
| 400 | Not a positive whole number, e.g. `abc`, `0`, `1.5` | `Validation failed`: `{ "field": "state_id", "message": "state_id must be a positive whole number" }` |
| 404 | No active state with that `state_id` | `State <state_id> not found`, e.g. `State 99 not found` |
| 404 | No active district with that `district_id` | `District <district_id> not found`, e.g. `District 9999 not found` |

An existing state or district always has at least one district or city, so an empty `data` array doesn't occur with the seeded data.

---

## GET /health

Checks that the server and database are up. No auth. Note this is at the root, not under `/api/v1`.

```bash
curl http://localhost:5000/health
```

**200 OK** (or **503** with `"database": "down"`)

```json
{
  "success": true,
  "message": "OK",
  "data": { "environment": "development", "uptime": 12.3, "timestamp": "2026-11-26T07:54:25.851Z", "database": "up" }
}
```

---

## Uploaded files

Logos are served at `GET /uploads/<key>`, e.g. `http://localhost:5000/uploads/logos/<uuid>.png`. No auth is needed. Only `logos/` is public. Student Aadhaar copies (`student-aadhaar/`) and photos (`student-photos/`) are private and return 404 at that URL. When storage moves to S3, only `src/services/storage.service.ts` changes. The stored keys stay the same.

---

## Status codes

| Code | Meaning |
|---|---|
| 200 | OK |
| 201 | Created |
| 400 | Validation failed or malformed JSON |
| 401 | Not logged in, or token invalid or expired |
| 403 | Logged in but not allowed, or a password change is required (`PASSWORD_CHANGE_REQUIRED`) |
| 404 | Route not found |
| 409 | Duplicate value |
| 500 | Server error (details are logged, not returned, in production) |
| 503 | Database unavailable (health check) |

## Roles

Seeded by `npm run migrate`:

| role_id | role_name |
|---|---|
| 1 | superAdmin |
| 2 | admin |
| 3 | principal |
| 4 | teacher |
| 5 | parent |
| 6 | classTeacher |
| 7 | student |
| 8 | accountant |

IDs reflect insert order on a fresh database. The code always looks roles up by name.

**`superAdmin` can call every endpoint.** It is allowed even where an endpoint lists other roles. On endpoints that take the `school_id` / `school_code` headers, it can use any school: the super admin has no school of its own (`school_id` is `null` in its token). The headers must still name an existing, active school, and `school_id` and `school_code` must match.

| Endpoint | superAdmin | admin | principal | classTeacher | teacher | parent |
|---|---|---|---|---|---|---|
| `POST /schoolRegistration` | Yes | | | | | |
| `GET /getSchools` | Yes | | | | | |
| `POST /saveStudentDetails` | Yes (any school) | Own school | Own school | Own school | | |
| `GET /getStudentDetails` | Yes (any school) | Own school | Own school | Own school | Own school | |
| `PUT /updateStudentDetails/:id` | Yes (any school) | Own school | Own school | Own school | | |
| `GET /getParentDetails` | Yes (any school) | Own school | Own school | Own school | | |
| `POST /bulkUploadStudents`, `GET /downloadStudentTemplate`, `POST /resendLoginDetails` | Yes (any school) | Own school | Own school | Own school | | |
| `PUT /uploadStudentDocuments/:id` | Yes (any student) | | | | | Own children (`student`: self) |
| Classes and sections (all 8 endpoints) | Yes (any school) | Own school | Own school | | | |
| `POST /save…`, `GET /get…`, `PUT /update…/:id` for departments, teacher roles, subjects | Yes (any school) | Own school | Own school | Own school | | |
| `GET /states`, `/districts`, `/cities` | Open, no token needed | | | | | |
| `POST /auth/login`, `/auth/change-password`, `/auth/logout` | Any user | | | | | |

| 500 | Server error (details are logged, not returned, in production) |
| 503 | Database unavailable (health check) |

## Roles

Seeded by `npm run migrate`:

| role_id | role_name |
|---|---|
| 1 | superAdmin |
| 2 | admin |
| 3 | principal |
| 4 | teacher |
| 5 | parent |
| 6 | classTeacher |
| 7 | student |

IDs reflect insert order on a fresh database. The code always looks roles up by name.

**`superAdmin` can call every endpoint.** It is allowed even where an endpoint lists other roles. On endpoints that take the `school_id` / `school_code` headers, it can use any school: the super admin has no school of its own (`school_id` is `null` in its token). The headers must still name an existing, active school, and `school_id` and `school_code` must match.

| Endpoint | superAdmin | admin | principal | classTeacher | teacher | parent |
|---|---|---|---|---|---|---|
| `POST /schoolRegistration` | Yes | | | | | |
| `POST /saveStudentDetails` | Yes (any school) | Own school | Own school | Own school | | |
| `GET /getStudentDetails` | Yes (any school) | Own school | Own school | Own school | Own school | |
| `PUT /updateStudentDetails/:id` | Yes (any school) | Own school | Own school | Own school | | |
| `GET /getParentDetails` | Yes (any school) | Own school | Own school | Own school | | |
| `POST /bulkUploadStudents`, `GET /downloadStudentTemplate`, `POST /resendLoginDetails` | Yes (any school) | Own school | Own school | Own school | | |
| `PUT /uploadStudentDocuments/:id` | Yes (any student) | | | | | Own children (`student`: self) |
| Classes and sections (all 8 endpoints) | Yes (any school) | Own school | Own school | | | |
| `GET /states`, `/districts`, `/cities` | Open, no token needed | | | | | |
| `POST /auth/login`, `/auth/change-password`, `/auth/logout` | Any user | | | | | |
