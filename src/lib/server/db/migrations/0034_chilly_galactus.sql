ALTER TYPE "public"."notification_type" ADD VALUE 'required_document_assigned';--> statement-breakpoint
CREATE TABLE "required_document_completions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"required_document_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "req_doc_completions_user_unique" UNIQUE("required_document_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "required_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"created_by_id" uuid NOT NULL,
	"scope" text DEFAULT 'team' NOT NULL,
	"scope_group_id" uuid,
	"scope_role" text,
	"due_date" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "required_documents_team_doc_unique" UNIQUE("team_id","document_id")
);
--> statement-breakpoint
ALTER TABLE "required_document_completions" ADD CONSTRAINT "required_document_completions_required_document_id_required_documents_id_fk" FOREIGN KEY ("required_document_id") REFERENCES "public"."required_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "required_document_completions" ADD CONSTRAINT "required_document_completions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "required_documents" ADD CONSTRAINT "required_documents_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "required_documents" ADD CONSTRAINT "required_documents_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "required_documents" ADD CONSTRAINT "required_documents_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "required_documents" ADD CONSTRAINT "required_documents_scope_group_id_groups_id_fk" FOREIGN KEY ("scope_group_id") REFERENCES "public"."groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "req_doc_completions_req_doc_idx" ON "required_document_completions" USING btree ("required_document_id");--> statement-breakpoint
CREATE INDEX "req_doc_completions_user_idx" ON "required_document_completions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "required_documents_team_idx" ON "required_documents" USING btree ("team_id");