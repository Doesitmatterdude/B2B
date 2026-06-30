# Requirements Document

## Introduction

The Bucato Laundry Service Management System (BLS) is a B2B laundry management platform for Bucato Laundry Service, which manages institutional clients such as Hotels, Hostels, PGs, Coaching Centers, and Schools. The system tracks cloth movement across a strictly enforced four-stage count workflow (Pickup, Tagging, Packing, Delivery), manages a nine-stage lot lifecycle, isolates each client's data, supports offline field operations, and provides investigations, complaint handling, analytics, and an operational dashboard.

This document specifies the functional and non-functional requirements for the first build. Billing and invoicing (including GST billing) are explicitly out of scope for this build (see Requirement 23). The system serves four roles: Admin, Delivery Boy, Tagger, and Packer. No client-facing portal exists; all client data is managed by Admin.

## Glossary

- **BLS**: The Bucato Laundry Service Management System being specified by this document.
- **Admin**: A web-portal user role with full control over clients, schedules, orders, analytics, settings, complaints, and reports.
- **Delivery_Boy**: A mobile (PWA) user role that performs Stage 1 pickup counts and Stage 4 delivery counts at client locations.
- **Tagger**: A plant-floor user role (tablet/mobile) that performs Stage 2 tagging counts, quality control, discrepancy classification, and defect flagging.
- **Packer**: A plant-floor user role (tablet/mobile) that performs Stage 3 packing counts and three-way reconciliation.
- **Worker**: Any of the Delivery_Boy, Tagger, or Packer roles (field or plant operatives).
- **Client**: An institutional customer of Bucato Laundry Service, classified by Client_Type.
- **Client_Type**: The classification of a Client as one of Hotel, Hostel, PG, Coaching Center, or School.
- **Lot**: A tracked batch of cloth items belonging to a single Client for a single pickup-to-delivery cycle.
- **Lot_Item**: A line within a Lot recording the quantity for a specific item type.
- **Item_Type**: A category of cloth (for example, bedsheet, towel, uniform) defined in the Item_Type_Catalog.
- **Item_Column**: An admin-configured per-client item type used as a counting column on count forms.
- **Item_Type_Catalog**: The system-wide catalog of available Item_Types maintained in Settings.
- **Stage_1_Count**: The per-item pickup count captured by a Delivery_Boy at the Client location.
- **Stage_2_Count**: The per-item tagging recount captured by a Tagger at the laundry facility.
- **Stage_3_Count**: The per-item packing count captured by a Packer at the laundry facility.
- **Stage_4_Count**: The per-item delivery (return) count captured by a Delivery_Boy at the Client location.
- **Count_Workflow**: The ordered four-stage sequence Stage_1_Count, Stage_2_Count, Stage_3_Count, Stage_4_Count.
- **Lot_Lifecycle**: The ordered nine-stage status sequence COLLECTED, TAGGED, WASHED, DRYING, IRONED, PACKED, READY, DELIVERED, COMPLETED.
- **Discrepancy**: A per-item difference between counts at adjacent stages, classified as Missing, Extra, Unknown, or Found.
- **Defect**: A flagged damage condition on items, classified as Stained, Torn, Burn, or Button Missing.
- **Investigation**: A case record opened to track recovery of a net shortfall, with lifecycle Open, Investigating, Recovered, Compensation, Closed.
- **Complaint**: A record logged by Admin on behalf of a Client, with lifecycle Open, In Progress, Resolved.
- **Bag**: A labeled container assigned to a Hostel or PG Client used to group counts during the Count_Workflow.
- **Shortfall_Threshold**: The Admin-configured net-shortfall quantity that triggers automatic Investigation creation.
- **RLS**: Row-Level Security policies enforced by the PostgreSQL database that always scope records by Tenant_Id, and additionally scope by Client Scope for non-Admin roles.
- **Tenant_Id**: The identifier of the Operator Tenant, present on every database table record, used to isolate one operator's data from any other operator tenant and to support future multi-operator scale.
- **Operator Tenant**: The single Bucato Laundry Service business that owns all data in this build; represented by one Tenant_Id value present on every record, reserved to enable future multi-operator SaaS scale.
- **Client Scope**: A Client scope identifier persisted on every record belonging to a specific Client, used to keep each Client's data isolated from other Clients within the same Operator Tenant and to restrict non-Admin Workers to their assigned Client(s).
- **Token Family**: The set of refresh tokens descended from a single initial login through successive refresh-token rotations; used to revoke all related tokens when refresh-token reuse is detected.
- **Transactional Outbox**: A durable record of a pending alert, notification, or job written within the same database transaction as the change that triggers it, so that the pending work is not lost if a process restarts.
- **Version Token**: A value associated with a server-side record that changes on each modification, captured by a locally recorded offline entry as its base version to enable optimistic-concurrency conflict detection during synchronization.
- **OTP**: A one-time passcode delivered to a Worker by SMS or WhatsApp for passwordless login.
- **JWT**: A signed JSON Web Token used for authenticated session access.
- **Audit_Log**: An immutable, append-only record of security-relevant and override actions.
- **Admin_Alert**: An internal notification raised to Admin (and relevant Workers) by the system; no client-facing notifications are sent.
- **TAT**: Turnaround time, the elapsed duration from Stage_1_Count to lot COMPLETED status.
- **Idempotency_Key**: A client-generated unique identifier attached to a count submission or locally stored offline entry, used to ensure that repeated submissions of the same entry create at most one Lot or count record.
- **DELIVERED-with-pending**: A Lot state entered after Stage_4_Count when the Lot has unresolved Missing or Deferred items; the Lot is recorded as delivered but is blocked from transitioning to COMPLETED until all such items are resolved.
- **Deferred**: A classification applied to a shortfall item at Stage_4_Count indicating the item was retained for a later delivery rather than treated as Missing.
- **Stage_Interval_Attribution**: The assignment of per-item net shortfall quantities to the count interval in which the loss occurred, where the Pickup-to-Tagging interval receives the quantity by which Stage_1_Count exceeds Stage_2_Count and the Tagging-to-Packing interval receives the quantity by which Stage_2_Count exceeds Stage_3_Count.

## Requirements

### Requirement 1: User Authentication

**User Story:** As a system operator, I want secure role-appropriate authentication, so that only authorized users access the system and field workers can log in without passwords.

#### Acceptance Criteria

1. WHEN an Admin submits valid email and password credentials, THE BLS SHALL issue a JWT access token valid for 15 minutes and a refresh token valid for 7 days.
2. WHEN a Worker submits a registered phone number, THE BLS SHALL generate a 6-digit numeric OTP that expires 5 minutes after issuance and send the OTP to that phone number via WhatsApp, and SHALL send the OTP via SMS when WhatsApp delivery fails.
3. WHEN a Worker submits an OTP that matches the issued OTP and has not expired, THE BLS SHALL issue a JWT access token valid for 15 minutes and a refresh token valid for 7 days.
4. IF a submitted OTP is expired or does not match the issued OTP, THEN THE BLS SHALL reject the login attempt and return an authentication error that does not disclose which condition failed.
5. WHEN a valid refresh token is presented before its 7-day expiry, THE BLS SHALL issue a new JWT access token valid for 15 minutes.
6. IF an access token presented to a protected endpoint is expired or invalid, THEN THE BLS SHALL reject the request with an unauthorized error.
7. THE BLS SHALL store Admin passwords using Argon2id hashing.
8. IF a submitted phone number is not registered to a Worker, THEN THE BLS SHALL reject the login attempt and SHALL NOT send an OTP.
9. IF a Worker submits 5 consecutive invalid OTPs within a 15-minute window, THEN THE BLS SHALL lock OTP login for that phone number for 15 minutes.
10. WHEN a Worker or Admin logs out, THE BLS SHALL revoke the associated refresh token so that it can no longer be used to issue access tokens.
11. WHEN a valid refresh token is used to obtain a new access token, THE BLS SHALL issue a new refresh token and invalidate the presented refresh token (one-time-use rotation).
12. IF a refresh token that has already been rotated out (previously used) is presented, THEN THE BLS SHALL reject the request and revoke all refresh tokens in that token's family.
13. THE BLS SHALL store the refresh token in a manner not readable by client-side scripts (for example, an httpOnly secure cookie) and SHALL NOT persist the refresh token in browser local storage.
14. IF the number of OTP requests from a single source network identifier exceeds the configured per-identifier threshold within the configured window, THEN THE BLS SHALL reject further OTP requests from that identifier until the window resets.

### Requirement 2: Role-Based Access Control

**User Story:** As an Admin, I want permissions enforced by role, so that each user can only perform actions allowed for their role.

#### Acceptance Criteria

1. THE BLS SHALL enforce role-based permission checks at the route guard layer, the service layer, and the PostgreSQL Row-Level Security layer.
2. IF a user requests an action not permitted for the assigned role, THEN THE BLS SHALL reject the request with an authorization error.
3. WHERE a user holds the Delivery_Boy role, THE BLS SHALL permit access to Stage_1_Count and Stage_4_Count operations and SHALL deny access to Admin portal operations.
4. WHERE a user holds the Tagger role, THE BLS SHALL permit access to Stage_2_Count, discrepancy classification, and defect flagging operations.
5. WHERE a user holds the Packer role, THE BLS SHALL permit access to Stage_3_Count and three-way reconciliation operations.
6. WHERE a user holds the Admin role, THE BLS SHALL permit access to client management, schedule, order, analytics, settings, complaint, and report operations.

### Requirement 3: Tenant and Client Data Isolation

**User Story:** As a compliance owner, I want operator-tenant isolation plus strict per-client isolation, so that no client's data leaks to another client and workers only see clients they are assigned to.

#### Acceptance Criteria

1. THE BLS SHALL persist a non-null Tenant_Id (the operator tenant) on every database table record, and SHALL persist a Client scope identifier on every record that belongs to a specific Client.
2. THE BLS SHALL enforce Row-Level Security policies on every database table that filter records by the Tenant_Id of the authenticated request context.
3. WHERE the authenticated role is a Worker (Delivery_Boy, Tagger, or Packer), THE BLS SHALL additionally restrict reads and writes to records belonging to the Client(s) the Worker is assigned to in the request context.
4. WHERE the authenticated role is Admin, THE BLS SHALL permit reads across all Clients within the authenticated operator Tenant_Id, including aggregate and multi-client queries, and SHALL NOT return records of any other operator tenant.
5. IF a request attempts to read, modify, or delete a record outside its authorized Tenant_Id or (for a Worker) outside its authorized Client scope, THEN THE BLS SHALL deny the operation, leave the targeted record unchanged, and return an authorization error.
6. THE BLS SHALL exclude records whose deletedAt value is set from results returned to application read operations, while retaining those records in storage.
7. IF a request is presented without a resolvable Tenant_Id (and, for Workers, a resolvable Client scope) in its authenticated context, THEN THE BLS SHALL deny the operation, return zero records, and return an authorization error.
8. IF a write operation attempts to set or change a record's Tenant_Id or Client scope to a value outside the authorized context, THEN THE BLS SHALL reject the operation, leave any existing record unchanged, and return an authorization error.
9. FOR ALL queries executed by a Worker, the returned result set SHALL contain no record belonging to a Client outside that Worker's authorized Client scope, and FOR ALL queries by any role the result set SHALL contain no record of a different operator Tenant_Id (cross-client and cross-tenant non-leakage property).

### Requirement 4: Client Management

**User Story:** As an Admin, I want to manage institutional clients, so that I can maintain an accurate roster of accounts and their configurations.

#### Acceptance Criteria

1. WHEN an Admin completes the add-client wizard with required client details and a Client_Type, THE BLS SHALL create a Client record.
2. THE BLS SHALL present the client roster as a table that supports search and filtering by Client_Type and active status.
3. WHEN an Admin configures Item_Columns for a Client, THE BLS SHALL store the selected Item_Types as that Client's per-client count columns.
4. WHEN an Admin assigns exactly two fixed weekdays to a Client, THE BLS SHALL store those two weekdays as the Client's recurring schedule days.
5. WHERE a Client has Client_Type Hotel, THE BLS SHALL allow the Client to be flagged for same-day or next-day turnaround.
6. WHEN an Admin deactivates a Client, THE BLS SHALL exclude that Client from new schedule generation while retaining the Client's historical records.
7. WHEN an Admin opens the Client 360 view for a Client, THE BLS SHALL display that Client's profile, schedule, item configuration, lots, complaints, and outstanding issues.

### Requirement 5: Schedule Management

**User Story:** As an Admin, I want a weekly schedule calendar for all clients, so that I can plan pickups and deliveries and manage holidays.

#### Acceptance Criteria

1. THE BLS SHALL display a weekly master calendar showing scheduled pickups and deliveries for all active Clients.
2. THE BLS SHALL color-code each calendar entry by Client_Type using Amber for Hotel, Teal for Hostel, Blue for School, Green for PG, and Orange for Coaching Center.
3. WHEN an Admin selects a date, THE BLS SHALL display the daily route view listing Clients scheduled for that date.
4. WHEN an Admin marks a date as a holiday, THE BLS SHALL exclude that date from schedule generation for all Clients.

### Requirement 6: Item Type Catalog

**User Story:** As an Admin, I want a central item type catalog, so that per-client item columns are drawn from a consistent set.

#### Acceptance Criteria

1. WHEN an Admin adds an Item_Type to the Item_Type_Catalog, THE BLS SHALL make that Item_Type available for selection as an Item_Column.
2. WHEN an Admin configures a Client's Item_Columns, THE BLS SHALL restrict selectable Item_Types to those present in the Item_Type_Catalog.

### Requirement 7: Bag Management

**User Story:** As an Admin, I want to assign bags to hostel and PG clients, so that counts can be tracked per bag for those clients.

#### Acceptance Criteria

1. WHERE a Client has Client_Type Hostel or PG, THE BLS SHALL allow an Admin to assign one or more Bags to that Client.
2. IF an Admin attempts to assign a Bag to a Client whose Client_Type is neither Hostel nor PG, THEN THE BLS SHALL reject the assignment, retain the Client record unchanged, and display an error message indicating that Bags can be assigned only to Hostel or PG clients.
3. WHEN an Admin creates a Bag, THE BLS SHALL record the Bag label (1 to 100 characters), description (0 to 500 characters), tag number (1 to 50 characters), and a status of either Active or Inactive.
4. IF an Admin creates or updates a Bag with a tag number that is already assigned to any existing Bag, THEN THE BLS SHALL reject the operation, retain all existing Bag records unchanged, and display an error message indicating that the tag number must be unique.
5. WHERE a Client has at least one Active Bag, THE BLS SHALL record Stage_1_Count, Stage_2_Count, Stage_3_Count, discrepancies, defects, and pending items (each a non-negative integer from 0 to 999,999) against the Bag identifier.
6. IF a Client has no assigned Bag, THEN THE BLS SHALL record counts against a single standard batch with a null Bag identifier.
7. WHEN an Admin sets a Bag's status to Inactive, THE BLS SHALL retain all previously recorded counts against that Bag identifier and reject any subsequent attempt to record new counts against that Bag, displaying an error message indicating the Bag is Inactive.
8. WHEN an Admin views Bag totals for a Client, THE BLS SHALL display the per-bag totals for each Active and Inactive Bag, the per-client total across all Bags, and an overall summary.

### Requirement 8: Stage 1 Pickup Count

**User Story:** As a Delivery_Boy, I want to record a pickup count at the client location, so that the lot is created with an accurate starting count.

#### Acceptance Criteria

1. WHEN a Delivery_Boy opens the pickup count form for a scheduled Client, THE BLS SHALL display one non-negative integer count input per configured Item_Column for that Client.
2. WHEN a Delivery_Boy changes any per-item count, THE BLS SHALL recalculate and display the grand total within 1 second of the change.
3. WHEN a Delivery_Boy submits a Stage_1_Count, THE BLS SHALL capture the Delivery_Boy GPS location (latitude and longitude) and a UTC timestamp and persist them with the count.
4. IF a Delivery_Boy submits a Stage_1_Count without a Client digital signature, THEN THE BLS SHALL reject the submission, retain all entered count values, and indicate that a Client digital signature is required.
5. WHEN a Stage_1_Count is accepted, THE BLS SHALL create a Lot with status COLLECTED and persist the per-item Stage_1_Count values as Lot_Items.
6. WHERE the Delivery_Boy captures a photo during pickup, THE BLS SHALL store the photo associated with the Lot.
7. WHERE the scheduled Client is a Hostel or PG client type with at least one Active Bag, THE BLS SHALL display one count input per Bag for each configured Item_Column and include every Bag count in the grand total.
8. IF a Delivery_Boy enters a per-item count that is negative, non-integer, or greater than 9,999, THEN THE BLS SHALL reject the Stage_1_Count submission, indicate which per-item count is invalid, and retain all other entered count values.
9. WHEN a Delivery_Boy submits a Stage_1_Count using a client-generated idempotency key, THE BLS SHALL create at most one Lot for that idempotency key and ignore any duplicate submission bearing the same key.

### Requirement 9: Stage 2 Tagging Count

**User Story:** As a Tagger, I want to recount items against pickup counts, so that discrepancies are identified early at the plant.

#### Acceptance Criteria

1. THE BLS SHALL list Lots with status COLLECTED in the Tagger incoming queue.
2. WHEN a Tagger opens the tagging count form for a Lot, THE BLS SHALL display the Stage_1_Count expected value alongside each per-item entry.
3. IF a per-item Stage_2_Count differs from the corresponding Stage_1_Count and the Tagger has not classified the difference as Missing, Extra, Unknown, or Found, THEN THE BLS SHALL reject the submission, retain the entered values, and indicate that each difference must be classified.
4. IF a Tagger flags a Defect without selecting a Defect classification of Stained, Torn, Burn, or Button Missing or without an attached photo, THEN THE BLS SHALL reject the Defect, retain the entered values, and indicate the missing field.
5. WHEN a Stage_2_Count is accepted and no Discrepancy is recorded, THE BLS SHALL persist the per-item Stage_2_Count values and transition the Lot status to TAGGED.
6. WHERE the Lot belongs to a Client with at least one Active Bag, THE BLS SHALL group the displayed counts by Bag and persist the Stage_2_Count values against the Bag identifier.
7. WHEN a Stage_2_Count is accepted and a Discrepancy is recorded, THE BLS SHALL persist the per-item Stage_2_Count values, retain the Lot status as COLLECTED, and withhold the TAGGED transition until the Admin acknowledges the Discrepancy Admin_Alert (per Requirement 12).

### Requirement 10: Stage 3 Packing Count and Reconciliation

**User Story:** As a Packer, I want a three-way reconciliation at packing, so that net shortfalls are detected and investigated.

#### Acceptance Criteria

1. THE BLS SHALL list Lots with status IRONED in the Packer queue, ordered with Hotel Client Lots first and all other Client Lots after, and within each group ordered by the earliest Stage_1_Count timestamp first.
2. WHEN a Packer opens the packing count form for a Lot, THE BLS SHALL display the Stage_1_Count, Stage_2_Count, and Stage_3_Count values side by side per item.
3. WHEN a Packer opens the packing count form for a Lot, THE BLS SHALL compute the per-item net shortfall as Stage_1_Count minus Stage_3_Count counted as zero when the result is negative, and the Lot net shortfall as the sum of all per-item net shortfalls.
4. WHEN the Lot net shortfall is computed, THE BLS SHALL attribute the per-item loss to the Pickup-to-Tagging interval in the quantity by which Stage_1_Count exceeds Stage_2_Count, and to the Tagging-to-Packing interval in the quantity by which Stage_2_Count exceeds Stage_3_Count.
5. WHERE the Lot belongs to a Hostel or PG Client that has at least one Active Bag, THE BLS SHALL compute and display the net shortfall per Bag in addition to the per-Lot net shortfall.
6. IF the Lot net shortfall computed at Stage_3_Count exceeds the Shortfall_Threshold, THEN THE BLS SHALL automatically create exactly one Investigation for the Lot recording the per-item net shortfall quantities and their stage-interval attribution.
7. WHEN a Packer flags an item as Missing or damaged, THE BLS SHALL require a reason selected from the Discrepancy classifications (Missing, Extra, Unknown, Found) or Defect classifications (Stained, Torn, Burn, Button Missing), a note of at most 500 characters, and at least one attached photo.
8. IF a Packer attempts to submit a Missing or damaged flag without a selected reason or without at least one attached photo, THEN THE BLS SHALL reject the flag and return a validation error indicating the missing field.
9. WHEN a Stage_3_Count is accepted, THE BLS SHALL persist the per-item Stage_3_Count values, generate a packing slip, and transition the Lot status to PACKED.

### Requirement 10A: Packing Slip Round-Trip Integrity

**User Story:** As an Admin, I want the generated packing slip to faithfully represent the recorded packing data, so that printed and re-read slip data remain consistent.

#### Acceptance Criteria

1. WHEN a packing slip is generated from a Lot, THE BLS SHALL include every Lot_Item and its Stage_3_Count quantity on the slip.
2. FOR ALL generated packing slips, parsing the slip back into structured data SHALL produce per-item quantities equal to the Stage_3_Count values used to generate the slip (round-trip property).

### Requirement 11: Stage 4 Delivery Count

**User Story:** As a Delivery_Boy, I want to record returned items at delivery, so that pending and missing items are tracked accurately.

#### Acceptance Criteria

1. WHEN a Delivery_Boy opens the delivery count form for a Lot, THE BLS SHALL pre-fill each per-item reference value from the Stage_3_Count as a read-only reference.
2. WHEN a Delivery_Boy submits a Stage_4_Count, THE BLS SHALL capture the GPS location (latitude and longitude), a UTC timestamp, and a Client digital signature and persist them with the count.
3. IF a Delivery_Boy submits a Stage_4_Count without a captured GPS location or without a Client digital signature, THEN THE BLS SHALL reject the submission, retain all entered counts, and indicate the missing field.
4. IF a per-item Stage_4_Count is less than the Stage_3_Count reference, THEN THE BLS SHALL require the Delivery_Boy to classify each shortfall item as Missing (not returned and not expected to be returned) or Deferred (retained for a later delivery) before the submission completes.
5. WHEN every per-item Stage_4_Count equals its Stage_3_Count reference, THE BLS SHALL transition the Lot status to DELIVERED.
6. WHILE a Lot has Deferred or Missing items after Stage_4_Count, THE BLS SHALL set the Lot to the DELIVERED-with-pending state.
7. WHEN all Missing and Deferred items of a Lot in the DELIVERED-with-pending state are resolved, THE BLS SHALL transition the Lot status to COMPLETED.

### Requirement 12: Four-Stage Workflow Enforcement

**User Story:** As an Admin, I want the four-stage count workflow strictly enforced, so that no counting stage is skipped.

#### Acceptance Criteria

1. THE BLS SHALL require the Count_Workflow stages to be completed in the order Stage_1_Count, Stage_2_Count, Stage_3_Count, Stage_4_Count.
2. IF a count submission is attempted for a stage whose immediately preceding stage is not in a completed state, THEN THE BLS SHALL reject the submission, SHALL NOT record any count values for the attempted stage, and SHALL return a workflow-violation error identifying the required preceding stage.
3. WHEN a Discrepancy is recorded at any stage, THE BLS SHALL raise an Admin_Alert within 5 seconds of the recording and SHALL set the affected Lot to a blocked state that prevents its Lot_Lifecycle status from advancing to the next status.
4. WHILE a Lot is in a blocked state due to an unacknowledged Discrepancy Admin_Alert, THE BLS SHALL reject any count submission for the next stage of that Lot and SHALL return a discrepancy-block error indicating the unacknowledged alert.
5. WHEN an Admin records an explicit acknowledgment action against a Discrepancy Admin_Alert for a Lot, THE BLS SHALL clear that Lot's blocked state and SHALL permit the Lot to advance to the next stage.
6. WHEN an authorized Worker re-submits counts for a stage whose immediately succeeding stage is not yet complete, THE BLS SHALL replace the previously recorded counts for that stage with the re-submitted values and SHALL re-evaluate Discrepancy detection for that stage.

### Requirement 13: Lot Lifecycle Management

**User Story:** As an Admin, I want a controlled lot lifecycle, so that lot status transitions are valid and auditable.

#### Acceptance Criteria

1. THE BLS SHALL restrict forward Lot status transitions to advancing by exactly one status in the order COLLECTED, TAGGED, WASHED, DRYING, IRONED, PACKED, READY, DELIVERED, COMPLETED.
2. IF a forward transition skips one or more intermediate statuses, THEN THE BLS SHALL reject the transition, retain the current status, and return a transition error.
3. WHERE an Admin performs a backward status transition, THE BLS SHALL require an override reason of 10 to 500 characters and SHALL record the override in the Audit_Log.
4. IF a non-Admin user attempts a backward status transition, THEN THE BLS SHALL reject the transition, retain the current status, and return an authorization error.
5. WHILE a Lot is in the DELIVERED-with-pending state with unresolved pending or Deferred items, THE BLS SHALL block transition to COMPLETED.
6. WHEN any Lot status transition is accepted, THE BLS SHALL append a Lot status history record containing the previous status, the new status, the acting user identifier, and a UTC timestamp.

### Requirement 14: Investigations

**User Story:** As an Admin, I want investigation cases for shortfalls, so that missing-item recovery is tracked to closure.

#### Acceptance Criteria

1. WHEN an Investigation is created, including automatic creation per Requirement 10, THE BLS SHALL record the associated Lot, Client, Item_Type, shortfall quantity (an integer of at least 1), originating stage, responsible Worker, and an initial status of Open.
2. THE BLS SHALL restrict an Investigation status to exactly one of Open, Investigating, Recovered, Compensation, or Closed.
3. WHEN an Admin changes an Investigation status, THE BLS SHALL append an investigation event recording the previous status, the new status, the acting Admin, an optional note of at most 1000 characters, and a UTC timestamp.
4. THE BLS SHALL permit Investigation status transitions only along Open to Investigating, Investigating to Recovered, Investigating to Compensation, Recovered to Closed, and Compensation to Closed.
5. IF a status change request specifies a transition not permitted by the Investigation transition rules, THEN THE BLS SHALL reject the change, retain the current status, and return a transition error.
6. IF a user without the Admin role attempts to change an Investigation status, THEN THE BLS SHALL reject the change and return an authorization error.

### Requirement 15: Complaint Management

**User Story:** As an Admin, I want to log complaints on behalf of clients, so that client-reported issues are tracked to resolution.

#### Acceptance Criteria

1. WHEN an Admin logs a Complaint, THE BLS SHALL record a Complaint type of Missing Item, Damage, Delay, Wrong Count, Quality, or Other, and associate the Complaint with a Client.
2. THE BLS SHALL restrict a Complaint status to one of Open, In Progress, or Resolved.
3. WHEN an Admin changes a Complaint status, THE BLS SHALL persist the new status with the acting Admin and a UTC timestamp.

### Requirement 16: Offline Field Operation and Synchronization

**User Story:** As a Delivery_Boy, I want the field app to work offline, so that I can record counts without connectivity and sync later without duplicates.

#### Acceptance Criteria

1. WHILE the Delivery_Boy device has no network connectivity, THE BLS SHALL allow Stage_1_Count and Stage_4_Count entries to be recorded and stored locally on the device, each assigned a client-generated unique idempotency key.
2. WHEN network connectivity is restored, THE BLS SHALL begin synchronizing locally stored entries to the server within 30 seconds, in ascending order of their recorded UTC timestamps.
3. WHEN a locally stored entry is synchronized more than once, THE BLS SHALL apply the entry idempotently by its idempotency key so that no duplicate Lot or count record is created.
4. FOR ALL synchronized entries, applying the same entry repeatedly SHALL produce the same server state as applying it once (idempotence property).
5. IF a synchronized entry conflicts with server state that changed after the entry was recorded locally, THEN THE BLS SHALL reject the conflicting entry, retain the existing server state, and return a conflict indication.
6. IF synchronization of an entry fails, THEN THE BLS SHALL retain the entry locally and retry synchronization up to 5 times using the same idempotency key, and after exhausting retries SHALL mark the entry as a sync failure requiring manual retry.
7. THE BLS SHALL associate a version token with each server-side record that can be modified by a synchronized entry, and each locally recorded entry SHALL capture the base version token it was derived from.
8. IF a synchronized entry's captured base version token does not match the current server version token for the target record, THEN THE BLS SHALL reject the entry as a conflict, retain the existing server state, and return a conflict indication (optimistic concurrency).
9. THE BLS SHALL synchronize captured media files (photos and signatures) through a separate upload queue, independent of the count-data sync queue, so that a failed or large media upload does not block synchronization of count entries.

### Requirement 17: Operational Dashboard

**User Story:** As an Admin, I want an operational dashboard, so that I can monitor the business at a glance.

#### Acceptance Criteria

1. THE BLS SHALL display KPI cards for Active Clients, Today Pickups, Today Deliveries, Orders In Progress, Outstanding Dues, and Missing Items This Month.
2. THE BLS SHALL display the current day schedule on the dashboard.
3. THE BLS SHALL display an alert strip summarizing active Admin_Alerts.
4. WHEN dashboard data changes, THE BLS SHALL refresh the displayed KPI values to reflect the current data.

### Requirement 18: Analytics and Reporting

**User Story:** As an Admin, I want analytics and exportable reports, so that I can measure operations and performance.

#### Acceptance Criteria

1. THE BLS SHALL produce reports for total clothes washed per month, missing clothes, count discrepancies, Worker performance, client growth, workload heatmap, and TAT.
2. THE BLS SHALL aggregate operational data into daily rollup records used to compute analytics reports.
3. WHEN an Admin requests an export of a report, THE BLS SHALL generate the report as a CSV file or a PDF file as selected by the Admin.

### Requirement 19: Internal Notifications

**User Story:** As an Admin, I want internal alerts delivered reliably, so that staff are notified of operational events without notifying clients.

#### Acceptance Criteria

1. WHEN an Admin_Alert is raised, THE BLS SHALL deliver the alert to the relevant Admin and Worker recipients only.
2. THE BLS SHALL NOT send notifications to Clients.
3. WHEN a notification is sent, THE BLS SHALL attempt delivery via WhatsApp first, and SHALL deliver via SMS when WhatsApp delivery fails.
4. WHERE a recipient has an active web push subscription, THE BLS SHALL deliver the alert as a web push notification.

### Requirement 20: Immutable Audit Logging

**User Story:** As a compliance owner, I want an immutable audit trail, so that security-relevant and override actions are permanently recorded.

#### Acceptance Criteria

1. WHEN a user performs an authentication event, a permission-denied event, a Lot backward override, or a data modification, THE BLS SHALL append an Audit_Log record containing the acting user, the action, the affected record, and a UTC timestamp.
2. IF a request attempts to modify or delete an existing Audit_Log record, THEN THE BLS SHALL deny the request.

### Requirement 21: Media Storage and Access Control

**User Story:** As a compliance owner, I want media access controlled, so that photos and signatures are not publicly accessible.

#### Acceptance Criteria

1. WHEN a photo or signature is captured, THE BLS SHALL store the media file in cloud object storage and persist a media file reference associated with the related record.
2. WHEN an authorized user requests a stored media file, THE BLS SHALL return a time-limited signed URL for access.
3. WHEN a media file is uploaded, THE BLS SHALL validate the media content type against an allowed set and reject files whose content type is not allowed or whose size exceeds the configured maximum.
4. THE BLS SHALL issue signed URLs with a bounded, configured time-to-live and SHALL reject access through an expired signed URL.

### Requirement 22: Rate Limiting and Data Resilience

**User Story:** As a system operator, I want rate limiting and backups, so that the system resists abuse and data is recoverable.

#### Acceptance Criteria

1. IF the number of requests from a client identifier exceeds the configured token-bucket rate limit, THEN THE BLS SHALL reject further requests from that identifier with a rate-limit error until tokens replenish.
2. THE BLS SHALL perform a database backup at least once every 24 hours.
3. THE BLS SHALL retain point-in-time recovery capability for the database.

### Requirement 23: Build Scope Exclusion (Billing)

**User Story:** As a product owner, I want billing excluded from this build, so that the first build focuses on core operations.

#### Acceptance Criteria

1. THE BLS SHALL exclude billing, invoicing, and GST billing features from this build.
2. WHERE rate card data is captured, THE BLS SHALL store rate card records for future use without generating invoices.

### Requirement 24: Localization and Presentation

**User Story:** As an Admin, I want the system localized for the Indian market, so that times and currency are displayed correctly.

#### Acceptance Criteria

1. THE BLS SHALL display dates and times in the Asia/Kolkata timezone.
2. THE BLS SHALL store all timestamps in UTC.
3. THE BLS SHALL display monetary amounts in Indian Rupees and SHALL store monetary values as integer paise.
4. WHERE a user selects dark mode, THE BLS SHALL render the interface using the dark theme.

### Requirement 25: Reliable Asynchronous Processing

**User Story:** As a system operator, I want operational events processed reliably and asynchronously, so that alerts, notifications, and rollups are not lost when a process restarts.

#### Acceptance Criteria

1. WHEN an event that requires an Admin_Alert is committed (for example, a recorded Discrepancy per Requirement 12), THE BLS SHALL durably record the pending alert within the same database transaction as the triggering change (transactional outbox).
2. THE BLS SHALL process durably recorded pending alerts and notifications asynchronously through a job queue, and SHALL retry delivery on transient failure.
3. IF the processing of a queued job is interrupted by a process restart, THEN THE BLS SHALL resume processing of that job after restart so that the job is not lost.
4. THE BLS SHALL execute the analytics daily rollup (Requirement 18) as a scheduled queued job.
