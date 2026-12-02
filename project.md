Saree E-Commerce — Admin Panel, Backend & Database
1. Project Overview
Build a modern, lightweight, secure, maintainable, and scalable e-commerce administration system for a small saree business.
The business owns its products, inventory, and storage location. It uses third-party logistics providers such as DTDC or Delhivery to deliver orders to customers.
Initially, the application will have only one administrator who manages the entire business.
The primary objective is to develop a fully functional MVP that covers essential day-to-day business operations without introducing unnecessary features or architectural complexity.
The application must be designed so that additional features can be introduced in the future without requiring major changes to the existing architecture.
Current Development Scope

* Admin dashboard
* Backend APIs
* PostgreSQL database
* Single-admin authentication
* Product management
* Category management
* Inventory management
* Order management
* Customer management
* Payment tracking
* Shipping and fulfillment
* Invoice generation
* Business settings
* Internal activity logging

Do not develop the customer-facing e-commerce website during this phase. The storefront will be developed separately after the admin panel, backend, and database are completed and tested.
2. Technology Stack
Admin Frontend

* Next.js with App Router
* React
* TypeScript with strict mode
* Tailwind CSS
* shadcn/ui
* Lucide React
* React Hook Form
* Zod
* TanStack Table
* TanStack Query, where necessary
* Recharts for basic dashboard charts
* Sonner for notifications

Backend

* Next.js Route Handlers
* Node.js runtime
* REST APIs
* TypeScript
* Prisma ORM
* Zod for server-side validation
* Centralized error handling
* Structured application logging

Database

* PostgreSQL
* Prisma ORM
* Prisma migrations
* Database seed scripts
* Database indexes
* Foreign key constraints
* Database transactions

PostgreSQL must be used because it is free, open-source, reliable, and suitable for scalable e-commerce applications.
The database must remain independent of any specific hosting provider.
Authentication

* Auth.js
* Credentials-based authentication
* Argon2id password hashing
* Secure HTTP-only session cookies

Image Storage

* Local file storage for development
* Storage provider abstraction
* S3-compatible storage support when required in production

Development and Testing

* pnpm
* ESLint
* Prettier
* Vitest
* Playwright for essential end-to-end workflows

Use stable and mutually compatible package versions. Avoid adding dependencies that do not solve an actual project requirement.
3. Application Architecture
Use a feature-based modular monolith architecture.
The admin frontend and backend APIs must exist within a single Next.js application while maintaining clear separation between presentation, business logic, validation, and database operations.
Request Lifecycle
API Route → Authentication → Validation → Business Service → Database → Response
Architecture Principles

* Separation of concerns
* Single responsibility
* Reusable components
* Modular business logic
* Type safety
* Secure-by-default implementation
* Centralized configuration
* Consistent coding standards
* Maintainable database architecture
* Hosting-independent implementation
* Minimal and necessary dependencies

Keep API route handlers lightweight.
Do not write complex business logic directly inside React components or route handlers.
Business services should be reusable by the future customer-facing storefront.
Avoid excessive abstractions, unnecessary design patterns, and premature optimization.
4. Admin Authentication
Implement a secure authentication system for a single administrator.
Features

* Admin login
* Admin logout
* Change password
* Secure session management
* Session expiration
* Protected admin pages
* Protected backend APIs
* Login attempt rate limiting
* Last login timestamp

Create the initial administrator using a secure initialization script.
Ensure that changing the administrator's password invalidates existing sessions.
Restrictions

* No public admin registration
* No multiple administrators
* No role-based access control
* No employee management
* No permission management
* No hardcoded credentials

All authentication and access checks must be enforced on the server.
5. Dashboard Module
Create a simple dashboard that provides an overview of the business.
Overview Metrics

* Total products
* Active products
* Total inventory units
* Available inventory
* Low-stock products
* Out-of-stock products
* Total orders
* Pending orders
* Confirmed orders
* Shipped orders
* Delivered orders
* Cancelled orders
* Returned orders
* Total customers
* Total sales
* Payments received
* Pending payments
* Gross profit
* Inventory valuation

Dashboard Sections

* Recent orders
* Low-stock alerts
* Best-selling products
* Basic sales chart
* Order status overview
* Date-range filtering

All dashboard information must be calculated from actual database records.
Clearly distinguish revenue, payments received, refunds, gross profit, and pending COD settlements.
Do not represent gross profit as net business profit.
Avoid advanced analytics during the MVP phase.
6. Product Management Module
Allow the administrator to create, view, edit, and archive saree products.
Basic Product Information

* Product name
* Unique product ID
* SKU
* Slug
* Category
* Short description
* Detailed description
* Product tags

Saree-Specific Information

* Fabric
* Saree type
* Color
* Pattern
* Design
* Weaving type
* Border type
* Pallu design
* Saree length
* Saree width
* Blouse piece availability
* Blouse piece details
* Work or embroidery type
* Occasion
* Wash care instructions
* Product weight
* Package dimensions
* Country of origin
* Additional specifications

Keep product attributes flexible because different saree types may have different specifications.
Use structured database fields for commonly searched or filtered attributes and flexible validated fields for additional specifications.
Pricing

* Cost price
* Maximum retail price (MRP)
* Selling price
* Discount type
* Discount value
* Final selling price
* Applicable tax rate, if required
* HSN code, if applicable

Support:

* Percentage-based discounts
* Fixed-amount discounts

Calculate all final prices on the server.
Prevent negative prices, invalid discounts, and selling prices exceeding the MRP.
Store monetary values as integer paise using an appropriate database integer type to avoid floating-point calculation errors.
Product Images

* Primary image
* Multiple gallery images
* Image preview
* Image reordering
* Image replacement
* Image deletion
* Image alt text

Store image references in PostgreSQL, not actual image files.
Validate uploaded file types, actual file contents, and file sizes.
Product Variants
Support optional product variants based on colors, patterns, or designs.
Each variant should support:

* Unique SKU
* Variant name
* Color
* Design
* Cost price
* Selling price
* Stock quantity
* Product images
* Availability status

Products without customer-selectable variants should use an internal default variant to maintain consistent inventory and order logic.
Product Status

* Draft
* Active
* Inactive
* Archived

Also support a featured product flag for the future customer-facing storefront.
Do not permanently delete products associated with historical orders.
Product Listing Features

* Search by product name and SKU
* Filter by category
* Filter by product status
* Filter by stock availability
* Sort by price or creation date
* Server-side pagination

7. Category Management Module
Allow the administrator to manage product categories dynamically.
Features

* Create category
* Edit category
* Archive category
* Category name
* Unique slug
* Description
* Category image
* Display order
* Active or inactive status

Example categories:

* Silk Sarees
* Cotton Sarees
* Banarasi Sarees
* Kanjivaram Sarees
* Chiffon Sarees
* Georgette Sarees
* Organza Sarees
* Linen Sarees
* Bridal Sarees
* Printed Sarees
* Handloom Sarees

Categories must be database-driven rather than hardcoded.
Manage categories within the Products section of the admin panel.
8. Inventory Management Module
The business owns its entire inventory and operates from a single storage location.
Implement a dedicated inventory management module.
Inventory Features

* Physical stock quantity
* Available stock quantity
* Reserved stock quantity
* Low-stock threshold
* Out-of-stock tracking
* Stock replenishment
* Manual stock adjustment
* Damaged stock adjustment
* Returned stock management
* Physical stock reconciliation
* Inventory valuation
* Stock movement history

Inventory Movement Types

* Opening stock
* Stock replenishment
* Order reservation
* Reservation release
* Order shipment
* Customer return
* Return to origin
* Damaged stock
* Manual adjustment

Every inventory movement must record:

* Product ID
* Variant ID
* Movement type
* Quantity
* Previous stock balance
* Updated stock balance
* Reservation changes, where applicable
* Adjustment reason
* Related order ID, if applicable
* Date and time

Inventory Business Rules

* Available stock equals physical stock minus reserved stock.
* Reserve inventory when an order is confirmed.
* Reduce physical stock and release the corresponding reservation when the parcel is physically handed over to the courier.
* Creating an AWB or shipping label must not deduct physical inventory.
* Release reservations when an unshipped order is cancelled.
* Restore returned inventory only after the items have been physically received and inspected.
* Damaged returned items must not become available for sale.
* Prevent negative inventory.
* Prevent overselling during simultaneous order requests.
* Prevent duplicate inventory deductions.
* Record every stock adjustment.
* Maintain an immutable stock movement history.

Use atomic database operations and transactions for inventory management.
Do not implement multiple warehouses, supplier management, or purchase orders during the MVP phase.
9. Order Management Module
Build a centralized order management system.
Initially, the administrator should be able to manually create orders received through WhatsApp, Instagram, Facebook, telephone, or offline channels.
The same business service must support future orders from the customer-facing website.
Order Information

* Unique order number
* Customer name
* Customer phone number
* Customer email, if available
* Shipping address
* Billing address, if different
* Ordered products
* Product variants
* Product quantities
* Unit prices
* Product discounts
* Order-level discount
* Subtotal
* Applicable tax
* Shipping charges
* Final order amount
* Payment status
* Shipment status
* Order source
* Order date and time
* Customer notes
* Internal admin notes

Order Sources

* WhatsApp
* Instagram
* Facebook
* Telephone
* Offline
* Website
* Other

Order Status

* Pending
* Confirmed
* Packed
* Shipped
* Delivered
* Cancelled
* Returned

Define valid order status transitions and prevent invalid updates.
Maintain a timestamped order status history.
Order Features

* Create manual orders
* View order details
* Edit eligible orders
* Confirm orders
* Update order status
* Cancel orders
* Record cancellation reasons
* Manage payments
* Create shipments
* Track deliveries
* Record returns
* Record return reasons
* Generate invoices
* Search and filter orders
* View complete order history

Historical Data Preservation
Store order-time snapshots of:

* Product name
* SKU
* Selected variant
* Cost price
* Selling price
* Discount
* Tax
* Customer details
* Shipping address
* Billing address

Changes to current product information, pricing, or customer records must never modify historical orders.
Confirmed orders must not be silently edited in ways that create financial or inventory inconsistencies.
Use database transactions and idempotency for critical order operations.
10. Customer Management Module
Maintain a centralized customer database.
Customer Information

* Customer ID
* Full name
* Phone number
* Email address, optional
* Shipping addresses
* City
* State
* PIN code
* Country
* Customer notes
* Creation date

Customer Features

* Create customers
* Edit customer details
* Search customers
* View order history
* View total orders
* View delivered orders
* View total amount spent
* View last order date

Allow customers to be created automatically during manual order creation.
Normalize phone numbers and detect potential duplicate records.
Protect customer personal information.
Do not implement customer registration, customer login, loyalty programs, or marketing automation at this stage.
11. Payment Management Module
Implement a lightweight payment backend module.
Payment management should be accessible directly within the order details page rather than through a separate admin dashboard.
Payment Methods

* Cash on delivery
* UPI
* Bank transfer
* Cash
* Other

Payment Status

* Unpaid
* Partially paid
* Paid
* Failed
* Partially refunded
* Refunded

Payment Information

* Payment ID
* Related order
* Payment method
* Payment amount
* Transaction reference
* Payment date and time
* Payment notes
* Refund amount
* Refund date
* Refund reason

Support multiple payment records against a single order.
Calculate outstanding balances using actual payment and refund records.
Payment Rules

* Prevent invalid or negative payment amounts.
* Prevent refunds exceeding the refundable amount.
* Prevent duplicate payment recording.
* Preserve historical payment records.
* Maintain separate order and payment statuses.
* Track COD collection separately from courier settlement.

Initially, payments will be recorded manually.
Keep payment services extensible so that Razorpay or another payment gateway can be integrated in the future.
Do not integrate online payment gateways during the MVP phase.
Never store sensitive card or banking credentials.
12. Shipping & Fulfillment Module
Implement a dedicated backend module for third-party courier integrations.
The business will use logistics providers such as DTDC or Delhivery to deliver products to customers.
Shipping operations should be accessible from the order details page.
Core Shipping Features

* Courier provider selection
* PIN code serviceability verification
* Shipment creation
* Shipment cancellation
* AWB or tracking number management
* Shipping label generation
* Pickup scheduling, where supported
* Package weight and dimensions
* Shipment tracking
* Estimated delivery date
* Actual delivery date
* Shipping cost tracking
* Prepaid shipment support
* Cash-on-delivery shipment support
* Delivery failure tracking
* Return to Origin (RTO) tracking
* Shipment event history

Shipment Information

* Shipment ID
* Related order ID
* Courier provider
* External shipment ID
* AWB number
* Tracking URL
* Shipping label reference
* Package weight
* Package dimensions
* Shipping cost charged to customer
* Actual courier cost
* COD amount
* Pickup date
* Shipping date
* Estimated delivery date
* Actual delivery date
* Shipment status
* Delivery notes

Shipment Status

* Pending
* Booked
* Ready for pickup
* Picked up
* In transit
* Out for delivery
* Delivered
* Delivery failed
* RTO initiated
* RTO in transit
* RTO delivered
* Cancelled

Courier Integration Architecture
Create a common shipping provider interface.
Implement provider-specific adapters rather than coupling the order management system directly to an individual courier API.
The interface should support operations such as:

* checkServiceability()
* createShipment()
* cancelShipment()
* trackShipment()
* generateShippingLabel()
* schedulePickup()

Handle optional provider capabilities appropriately.
Integration Strategy

* Implement one actual courier provider initially.
* Select DTDC or Delhivery based on business requirements and available API credentials.
* Implement a manual shipping provider as a fallback.
* Make it possible to add additional courier adapters in the future.
* Use official provider documentation.
* Use sandbox environments where available.

If live API credentials are unavailable, complete the manual shipping workflow and provider interface. Clearly document the pending integration rather than pretending that a live courier integration is functional.
Webhook and Synchronization Requirements

* Implement provider webhook endpoints where supported.
* Verify incoming webhooks using provider-supported authentication mechanisms.
* Normalize provider-specific shipment statuses.
* Prevent duplicate webhook processing.
* Prevent duplicate shipment creation.
* Handle delayed and out-of-order tracking events.
* Maintain shipment event history.
* Support manual tracking synchronization.
* Apply request timeouts and appropriate retry handling.
* Reconcile uncertain shipment creation results before attempting another booking.

Courier API failures must not corrupt order or inventory records.
Cash on Delivery
If COD is enabled, track:

* COD amount
* Amount collected by courier
* Settlement status
* Settled amount
* Settlement reference
* Settlement date
* Pending settlement amount

Do not assume that a delivered COD order means the courier has transferred the money to the business.
Return to Origin
When a shipment is returned:

* Record the RTO status.
* Record the RTO reason, if available.
* Track additional courier charges.
* Restore inventory only after physical receipt and inspection.
* Record damaged stock separately.

Keep order status, shipment status, and payment status independent.
Do not implement advanced courier comparison, automatic courier selection, or complex logistics automation during the MVP phase.
13. Invoice & Billing Module
Implement basic invoice and receipt generation.
Invoices must be accessible directly from the order details page.
Invoice Information

* Unique invoice number
* Invoice date
* Order number
* Shop name
* Shop address
* Business contact information
* GSTIN, if applicable
* Customer information
* Billing address
* Product names
* SKU
* Product quantities
* Unit prices
* Discounts
* Applicable taxes
* Shipping charges
* Final amount

Features

* Generate invoice
* Download invoice as PDF
* Print invoice
* Print basic packing slip
* View previously generated invoices

Preserve historical invoice information.
Generate unique invoice numbers using a concurrency-safe mechanism.
Do not silently modify issued invoices.
Support GST-compatible invoice fields if the business is GST-registered. Do not charge or represent GST as collected without the appropriate business configuration.
Do not build a complete accounting or taxation system during the MVP phase.
14. Business Settings Module
Create a simple centralized business settings section.
Settings

* Shop name
* Shop logo
* Business email
* Business phone number
* WhatsApp number
* Business address
* Pickup address
* GSTIN, if applicable
* Invoice prefix
* Default currency
* Default shipping charges
* Default low-stock threshold
* Business time zone

Use INR as the default currency.
Use Asia/Kolkata as the default business time zone.
Store timestamps in UTC and convert them into the configured business time zone when displaying them.
Store sensitive third-party API credentials securely on the server. Never expose them to the client.
15. Activity & Audit Logging
Implement lightweight internal activity logging for critical business operations.
Track activities such as:

* Admin login
* Password changes
* Product creation
* Product updates
* Product price changes
* Inventory adjustments
* Order creation
* Order status changes
* Order cancellation
* Payment updates
* Shipment creation
* Refund recording
* Business settings updates

Each activity should record:

* Administrator ID
* Action type
* Entity type
* Entity ID
* Relevant change summary
* Date and time

Do not record passwords, authentication tokens, courier API credentials, or unnecessary customer personal information.
A separate audit log dashboard is not required for the MVP.
16. Database Architecture
Design a clean, normalized PostgreSQL relational database using Prisma.
Recommended Database Models
Authentication

* Admin

Products

* Product
* ProductVariant
* ProductImage
* Category

Inventory

* Inventory
* InventoryMovement

Customers

* Customer
* CustomerAddress

Orders

* Order
* OrderItem
* OrderStatusHistory

Payments

* Payment
* Refund

Shipping

* Shipment
* ShipmentEvent
* CodSettlement, if COD is enabled

Business

* Invoice
* BusinessSettings
* AuditLog

Add authentication-related models according to the selected session strategy.
Introduce additional models only if they are genuinely required to preserve data integrity or simplify a necessary business operation.
Database Requirements

* UUID primary keys
* Unique SKU constraints
* Unique product slug constraints
* Unique order numbers
* Unique invoice numbers
* Foreign key relationships
* Appropriate database indexes
* Database-level integrity constraints
* Created and updated timestamps
* Transaction-safe operations
* Archiving where necessary
* Historical data preservation
* Idempotency for critical operations

Add appropriate indexes for frequently searched and filtered fields, including order dates, order statuses, product categories, SKU, customer phone numbers, and shipment tracking numbers.
Use database constraints to enforce important financial and inventory invariants wherever practical.
Avoid unnecessary tables and excessive normalization.
17. Backend API Architecture
Implement versioned REST APIs using Next.js Route Handlers.
Base API path:
/api/v1
API Modules

* /api/v1/auth
* /api/v1/dashboard
* /api/v1/products
* /api/v1/categories
* /api/v1/inventory
* /api/v1/inventory/movements
* /api/v1/orders
* /api/v1/customers
* /api/v1/payments
* /api/v1/shipping
* /api/v1/shipping/webhooks
* /api/v1/invoices
* /api/v1/uploads
* /api/v1/settings

API Requirements

* Consistent response structure
* Proper HTTP methods
* Proper HTTP status codes
* Server-side authentication
* Server-side input validation
* Centralized error handling
* Server-side pagination
* Searching
* Filtering
* Sorting
* Request rate limiting
* Transaction-safe operations
* Idempotency for critical requests
* Basic API documentation

All administrative APIs must require authentication.
Authentication entry points and courier webhook endpoints must follow their appropriate security mechanisms.
The future customer-facing website must use dedicated public and customer APIs rather than directly accessing administrative endpoints.
Never expose internal product costs, private customer information, or sensitive configuration through public APIs.
18. Recommended Folder Structure
saree-shop/
├── prisma/
│   ├── schema.prisma
│   ├── migrations/
│   └── seed.ts
├── public/
├── src/
│   ├── app/
│   │   ├── (auth)/
│   │   │   └── login/
│   │   ├── (admin)/
│   │   │   └── admin/
│   │   │       ├── dashboard/
│   │   │       ├── products/
│   │   │       ├── inventory/
│   │   │       ├── orders/
│   │   │       ├── customers/
│   │   │       └── settings/
│   │   └── api/
│   │       ├── auth/
│   │       └── v1/
│   ├── modules/
│   │   ├── auth/
│   │   ├── dashboard/
│   │   ├── products/
│   │   ├── categories/
│   │   ├── inventory/
│   │   ├── orders/
│   │   ├── customers/
│   │   ├── payments/
│   │   ├── shipping/
│   │   │   └── providers/
│   │   ├── invoices/
│   │   ├── audit/
│   │   └── settings/
│   ├── components/
│   │   ├── ui/
│   │   ├── forms/
│   │   ├── tables/
│   │   └── layouts/
│   ├── lib/
│   │   ├── db.ts
│   │   ├── auth.ts
│   │   ├── storage/
│   │   ├── errors/
│   │   ├── logger/
│   │   └── validation/
│   ├── hooks/
│   ├── types/
│   └── config/
├── tests/
├── docs/
├── .env.example
├── package.json
└── README.md
Each business module should contain the necessary services, database operations, validation schemas, types, and business rules.
Do not create empty architectural layers merely to follow a design pattern.
Mark server-only modules appropriately to prevent sensitive server-side code from entering client-side bundles.
19. Admin UI/UX Requirements
Build a clean, modern, minimal, responsive, and professional admin dashboard.
The interface should be easy to operate for a non-technical shop owner.
Main Sidebar Navigation

* Dashboard
* Products
   * All products
   * Add product
   * Categories
* Inventory
   * Stock overview
   * Stock adjustments
   * Movement history
* Orders
   * All orders
   * Create order
* Customers
* Settings

Payment management, shipping management, invoice generation, and return management should be accessible inside the order details page.
Avoid creating separate sidebar sections for every backend module.
Design Requirements

* Consistent design system
* Responsive sidebar
* Mobile-friendly layout
* Clean typography
* Consistent spacing
* Reusable UI components
* Accessible forms
* Searchable data tables
* Server-side pagination
* Product image previews
* Status indicators
* Confirmation dialogs
* Loading skeletons
* Empty states
* Error states
* Toast notifications
* Breadcrumb navigation

Prioritize usability, readability, accessibility, and performance over unnecessary animations and decorative elements.
20. Security Requirements
Security must be implemented from the beginning rather than added after development.
Required Security Measures

* Secure password hashing
* Server-side authentication
* Secure session cookies
* Session expiration
* Protected admin pages
* Protected administrative APIs
* Login rate limiting
* Request rate limiting
* Server-side input validation
* SQL injection prevention
* XSS prevention
* CSRF protection where applicable
* Secure HTTP headers
* Environment variable validation
* File upload security
* Sensitive customer information protection
* Secure third-party API credential management
* Webhook authentication
* Webhook replay and duplicate processing protection
* No hardcoded secrets
* HTTPS in production
* Database backup and restore procedures

Never trust client-side financial calculations, stock quantities, order totals, discounts, or payment amounts without server-side validation.
Sanitize application logs and error responses.
Do not expose database errors, stack traces, secrets, or internal implementation details to users.
21. Scalability & Performance
The application must remain lightweight while supporting future business growth.
Requirements

* Modular business services
* Efficient database queries
* Appropriate database indexes
* Database connection management
* Server-side pagination
* Selective data fetching
* Prevention of N+1 database queries
* Transaction-safe order creation
* Concurrent inventory protection
* Image optimization
* Storage provider abstraction
* Stateless application logic where practical
* Centralized error handling
* Structured logging
* Basic health check endpoint

Use caching only where it provides a measurable benefit.
Do not cache critical inventory or payment information in ways that could produce inconsistent business data.
Production image storage must remain persistent across application deployments.
Keep the architecture extensible, but do not implement infrastructure or features solely for hypothetical future requirements.
22. Testing Requirements
Implement automated tests for essential business workflows.
Authentication

* Successful and unsuccessful login
* Unauthorized API access
* Session expiration
* Password change

Products

* Product creation
* Product updates
* Product archiving
* Pricing validation
* Discount calculations

Inventory

* Stock replenishment
* Stock adjustments
* Inventory reservation
* Concurrent order requests
* Overselling prevention
* Reservation release
* Duplicate stock deduction prevention

Orders

* Order creation
* Order confirmation
* Order cancellation
* Valid and invalid status transitions
* Historical pricing preservation

Payments

* Payment recording
* Partial payments
* Refund validation
* Outstanding balance calculations

Shipping

* Shipment creation
* Duplicate shipment prevention
* Courier API failure handling
* Webhook verification
* Duplicate webhook processing
* Out-of-order tracking events
* Delivery status synchronization
* RTO inventory handling

Invoices

* Invoice number uniqueness
* Invoice amount calculation
* Historical invoice preservation

Prioritize security, financial accuracy, inventory consistency, and data integrity.
Use PostgreSQL-backed integration tests for operations involving database transactions and concurrency.
23. Features Outside the MVP Scope
Do not implement the following features during this phase:

* Customer-facing storefront
* Customer mobile application
* Customer authentication
* Multiple administrators
* Role-based access control
* Employee management
* Multiple warehouses
* Supplier management
* Purchase orders
* Advanced coupon management
* Loyalty programs
* Online payment gateway integration
* WhatsApp automation
* Email marketing automation
* Advanced financial reports
* Expense management
* Complete accounting system
* Automatic courier comparison
* Automatic courier selection
* Microservices
* Dedicated background job infrastructure

These features may be introduced later based on actual business requirements.
Do not create placeholder modules for features outside the current scope.
24. Development Roadmap
Phase 1 — Project Foundation

* Initialize Next.js.
* Configure TypeScript and UI libraries.
* Configure PostgreSQL and Prisma.
* Design the database schema.
* Establish the modular architecture.
* Implement authentication.
* Configure validation and error handling.

Phase 2 — Products & Inventory

* Category management.
* Product management.
* Product variants.
* Image uploads.
* Inventory management.
* Inventory movement history.

Phase 3 — Customers & Orders

* Customer management.
* Manual order creation.
* Order lifecycle.
* Inventory reservations.
* Payment recording.
* Cancellation and return handling.

Phase 4 — Shipping & Billing

* Shipping provider abstraction.
* Manual shipping workflow.
* Initial courier integration.
* Shipment tracking.
* Webhook handling.
* COD settlement tracking, if applicable.
* RTO management.
* Invoice generation.
* Packing slips.

Phase 5 — Dashboard & Settings

* Dashboard metrics.
* Basic sales charts.
* Low-stock alerts.
* Business settings.
* Internal audit logging.

Phase 6 — Testing & Production Readiness

* Automated testing.
* Security review.
* Database integrity verification.
* Performance review.
* Bug fixing.
* Database backup and restore verification.
* API documentation.
* Application setup documentation.

25. Final Development Instructions
Before writing implementation code, prepare:

1. System architecture
2. Entity relationship diagram
3. Complete database schema
4. Module dependency structure
5. API endpoint definitions
6. Order lifecycle diagram
7. Inventory lifecycle
8. Payment lifecycle
9. Shipping lifecycle
10. Implementation roadmap

Keep architecture documentation concise and practical.
After preparing the architecture, implement the application systematically, module by module.
Do not leave incomplete business logic, placeholder APIs, hardcoded dashboard statistics, or mock data in the final implementation.
All completed modules must operate using the real PostgreSQL database.
If an external integration requires credentials that are unavailable, document that limitation clearly and ensure the manual fallback remains functional.
Run linting, TypeScript checks, automated tests, and production build verification before considering the implementation complete.
Final Deliverables

* Complete working admin panel
* Complete backend APIs
* PostgreSQL database schema
* Prisma migrations
* Secure admin initialization script
* Environment variable examples
* Essential automated tests
* API documentation
* Local development instructions
* Production setup instructions
* Database backup and restore instructions
* Third-party courier integration documentation
* Architecture and database documentation

The final deliverable must be a functional, secure, lightweight, maintainable, and scalable e-commerce administration system.
The primary focus is simplicity, security, data integrity, and practical business operations.
Avoid overengineering. Build only what is necessary for the MVP while ensuring that future features can be integrated without major architectural changes.
Complete and test the admin panel, backend, and database before starting development of the customer-facing storefront.