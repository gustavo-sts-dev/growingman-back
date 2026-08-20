-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('SUPERADMIN', 'TENANT_ADMIN', 'BARBER', 'CLIENT', 'RECEPTIONIST');

-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM ('PENDING_PAYMENT', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW');

-- CreateEnum
CREATE TYPE "ItemType" AS ENUM ('SERVICE', 'PRODUCT');

-- CreateEnum
CREATE TYPE "PaymentGateway" AS ENUM ('ASAAS', 'STRIPE', 'MERCADO_PAGO', 'MANUAL');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'APPROVED', 'REFUNDED', 'FAILED');

-- CreateEnum
CREATE TYPE "CashRegisterStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "TransactionType" AS ENUM ('INCOME', 'EXPENSE', 'ADVANCE', 'COMMISSION_PAYMENT');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'PIX', 'CREDIT_CARD', 'DEBIT_CARD', 'OTHER');

-- CreateTable
CREATE TABLE "Tenant" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "slug" VARCHAR(255) NOT NULL,
    "custom_domain" VARCHAR(255),
    "name" VARCHAR(255) NOT NULL,
    "theme_bg" VARCHAR(7) NOT NULL DEFAULT '#080808',
    "theme_card" VARCHAR(7) NOT NULL DEFAULT '#121212',
    "theme_text" VARCHAR(7) NOT NULL DEFAULT '#A1A1AA',
    "theme_title" VARCHAR(7) NOT NULL DEFAULT '#FFFFFF',
    "theme_button_bg" VARCHAR(7) NOT NULL DEFAULT '#FFFFFF',
    "theme_button_text" VARCHAR(7) NOT NULL DEFAULT '#000000',
    "theme_accent" VARCHAR(7) NOT NULL DEFAULT '#4ade80',
    "font_family" VARCHAR(50) NOT NULL DEFAULT 'Inter',
    "logo_url" VARCHAR(1024),
    "site_preset" VARCHAR(30) NOT NULL DEFAULT 'classic',
    "address" VARCHAR(255),
    "page_headline" VARCHAR(120),
    "page_subheadline" VARCHAR(280),
    "hero_layout" VARCHAR(20) NOT NULL DEFAULT 'center',
    "hero_image_url" VARCHAR(1024),
    "show_stats" BOOLEAN NOT NULL DEFAULT true,
    "show_team" BOOLEAN NOT NULL DEFAULT true,
    "show_reviews" BOOLEAN NOT NULL DEFAULT true,
    "stat_clients" VARCHAR(20),
    "stat_rating" VARCHAR(20),
    "stat_experience" VARCHAR(20),
    "plan_tier" VARCHAR(20) NOT NULL DEFAULT 'STARTER',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "stripe_account_id" VARCHAR(255),
    "asaas_wallet_id" VARCHAR(255),
    "mp_access_token" VARCHAR(255),
    "mp_user_id" VARCHAR(255),
    "mp_refresh_token" VARCHAR(255),
    "mp_token_expires_at" TIMESTAMPTZ,
    "whatsapp_session_status" VARCHAR(50) NOT NULL DEFAULT 'DISCONNECTED',
    "cancellation_policy_hours" INTEGER NOT NULL DEFAULT 2,
    "opening_time" VARCHAR(5) NOT NULL DEFAULT '08:00',
    "closing_time" VARCHAR(5) NOT NULL DEFAULT '18:00',
    "lunch_start" VARCHAR(5) DEFAULT '12:00',
    "lunch_end" VARCHAR(5) DEFAULT '13:00',
    "slot_interval_minutes" INTEGER NOT NULL DEFAULT 30,
    "global_commission_rate" DECIMAL(5,2) NOT NULL DEFAULT 50.00,
    "privacy_policy_url" VARCHAR(1024),
    "terms_of_service_url" VARCHAR(1024),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "role" "Role" NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "phone" VARCHAR(20) NOT NULL,
    "email" VARCHAR(255),
    "password_hash" VARCHAR(255),
    "lgpd_consent_at" TIMESTAMPTZ NOT NULL,
    "lgpd_anonymized_at" TIMESTAMPTZ,
    "fidelity_points" INTEGER NOT NULL DEFAULT 0,
    "no_show_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BarberProfile" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "user_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "default_commission_rate" DECIMAL(5,2) NOT NULL DEFAULT 50.00,
    "pix_key" VARCHAR(255),
    "bio" TEXT,
    "avatar_url" VARCHAR(1024),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "asaas_wallet_id" VARCHAR(255),

    CONSTRAINT "BarberProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CatalogItem" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "type" "ItemType" NOT NULL,
    "category" VARCHAR(50) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "image_url" VARCHAR(1024),
    "base_price" DECIMAL(10,2) NOT NULL,
    "duration_minutes" INTEGER NOT NULL DEFAULT 0,
    "fidelity_points_earned" INTEGER NOT NULL DEFAULT 0,
    "stock_quantity" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CatalogItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BarberItemOverride" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "barber_profile_id" UUID NOT NULL,
    "catalog_item_id" UUID NOT NULL,
    "custom_price" DECIMAL(10,2),
    "custom_duration_minutes" INTEGER,
    "custom_commission_rate" DECIMAL(5,2),

    CONSTRAINT "BarberItemOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Booking" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "client_id" UUID,
    "start_time" TIMESTAMPTZ NOT NULL,
    "end_time" TIMESTAMPTZ NOT NULL,
    "status" "BookingStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
    "total_amount" DECIMAL(10,2) NOT NULL,
    "deposit_paid" DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    "google_calendar_event_id" VARCHAR(255),
    "notes" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Booking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CashRegister" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "opened_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ,
    "opening_balance" DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    "closing_balance" DECIMAL(10,2),
    "status" "CashRegisterStatus" NOT NULL DEFAULT 'OPEN',
    "notes" TEXT,

    CONSTRAINT "CashRegister_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Transaction" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "cash_register_id" UUID,
    "barber_profile_id" UUID,
    "type" "TransactionType" NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "payment_method" "PaymentMethod" NOT NULL DEFAULT 'CASH',
    "description" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Transaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingItem" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "catalog_item_id" UUID NOT NULL,
    "barber_profile_id" UUID NOT NULL,
    "price_charged" DECIMAL(10,2) NOT NULL,
    "commission_rate_applied" DECIMAL(5,2) NOT NULL,

    CONSTRAINT "BookingItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "gateway_provider" "PaymentGateway" NOT NULL DEFAULT 'ASAAS',
    "gateway_transaction_id" VARCHAR(255),
    "payment_method" VARCHAR(50),
    "amount" DECIMAL(10,2) NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionLedger" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "booking_item_id" UUID NOT NULL,
    "barber_profile_id" UUID NOT NULL,
    "amount_due" DECIMAL(10,2) NOT NULL,
    "status" VARCHAR(50) NOT NULL DEFAULT 'UNPAID',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlockedSlot" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "barber_profile_id" UUID NOT NULL,
    "date" DATE,
    "start_time" VARCHAR(5) NOT NULL,
    "end_time" VARCHAR(5) NOT NULL,
    "is_recurring" BOOLEAN NOT NULL DEFAULT false,
    "recurring_days" INTEGER[],
    "reason" VARCHAR(255),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlockedSlot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Tenant_slug_key" ON "Tenant"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Tenant_custom_domain_key" ON "Tenant"("custom_domain");

-- CreateIndex
CREATE INDEX "Tenant_slug_idx" ON "Tenant"("slug");

-- CreateIndex
CREATE INDEX "Tenant_custom_domain_idx" ON "Tenant"("custom_domain");

-- CreateIndex
CREATE INDEX "User_tenant_id_idx" ON "User"("tenant_id");

-- CreateIndex
CREATE INDEX "User_tenant_id_role_idx" ON "User"("tenant_id", "role");

-- CreateIndex
CREATE UNIQUE INDEX "User_tenant_id_phone_key" ON "User"("tenant_id", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "BarberProfile_user_id_key" ON "BarberProfile"("user_id");

-- CreateIndex
CREATE INDEX "BarberProfile_tenant_id_idx" ON "BarberProfile"("tenant_id");

-- CreateIndex
CREATE INDEX "CatalogItem_tenant_id_idx" ON "CatalogItem"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "BarberItemOverride_barber_profile_id_catalog_item_id_key" ON "BarberItemOverride"("barber_profile_id", "catalog_item_id");

-- CreateIndex
CREATE INDEX "Booking_tenant_id_idx" ON "Booking"("tenant_id");

-- CreateIndex
CREATE INDEX "Booking_start_time_end_time_idx" ON "Booking"("start_time", "end_time");

-- CreateIndex
CREATE INDEX "Booking_tenant_id_status_idx" ON "Booking"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "Booking_tenant_id_start_time_idx" ON "Booking"("tenant_id", "start_time");

-- CreateIndex
CREATE INDEX "CashRegister_tenant_id_status_idx" ON "CashRegister"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "Transaction_tenant_id_type_idx" ON "Transaction"("tenant_id", "type");

-- CreateIndex
CREATE INDEX "Transaction_tenant_id_created_at_idx" ON "Transaction"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "Transaction_cash_register_id_idx" ON "Transaction"("cash_register_id");

-- CreateIndex
CREATE INDEX "BookingItem_booking_id_idx" ON "BookingItem"("booking_id");

-- CreateIndex
CREATE INDEX "Payment_booking_id_idx" ON "Payment"("booking_id");

-- CreateIndex
CREATE INDEX "CommissionLedger_barber_profile_id_status_idx" ON "CommissionLedger"("barber_profile_id", "status");

-- CreateIndex
CREATE INDEX "BlockedSlot_barber_profile_id_date_idx" ON "BlockedSlot"("barber_profile_id", "date");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BarberProfile" ADD CONSTRAINT "BarberProfile_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BarberProfile" ADD CONSTRAINT "BarberProfile_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CatalogItem" ADD CONSTRAINT "CatalogItem_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BarberItemOverride" ADD CONSTRAINT "BarberItemOverride_barber_profile_id_fkey" FOREIGN KEY ("barber_profile_id") REFERENCES "BarberProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BarberItemOverride" ADD CONSTRAINT "BarberItemOverride_catalog_item_id_fkey" FOREIGN KEY ("catalog_item_id") REFERENCES "CatalogItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashRegister" ADD CONSTRAINT "CashRegister_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_cash_register_id_fkey" FOREIGN KEY ("cash_register_id") REFERENCES "CashRegister"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_barber_profile_id_fkey" FOREIGN KEY ("barber_profile_id") REFERENCES "BarberProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingItem" ADD CONSTRAINT "BookingItem_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingItem" ADD CONSTRAINT "BookingItem_catalog_item_id_fkey" FOREIGN KEY ("catalog_item_id") REFERENCES "CatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingItem" ADD CONSTRAINT "BookingItem_barber_profile_id_fkey" FOREIGN KEY ("barber_profile_id") REFERENCES "BarberProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionLedger" ADD CONSTRAINT "CommissionLedger_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionLedger" ADD CONSTRAINT "CommissionLedger_booking_item_id_fkey" FOREIGN KEY ("booking_item_id") REFERENCES "BookingItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionLedger" ADD CONSTRAINT "CommissionLedger_barber_profile_id_fkey" FOREIGN KEY ("barber_profile_id") REFERENCES "BarberProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlockedSlot" ADD CONSTRAINT "BlockedSlot_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlockedSlot" ADD CONSTRAINT "BlockedSlot_barber_profile_id_fkey" FOREIGN KEY ("barber_profile_id") REFERENCES "BarberProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
