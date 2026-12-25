/**
 * E1.3 — the closed registry of audit-log action verbs.
 *
 * Each action maps to its canonical `resourceType`. The union {@link AuditAction}
 * (the keys of this object) is the ONLY thing `logAuditEvent` / `logAuditFromEvent`
 * accept, so a misspelled action becomes a compile error and the audit trail's
 * vocabulary stays consistent and queryable.
 *
 * **To add an action:** add a row here (grouped by resourceType) — and to the doc
 * table at `docs/.../reference/audit-actions`. Nothing else accepts free strings.
 */
export const AUDIT_ACTIONS = {
	// Documents & content
	'document.create': 'document',
	'document.update': 'document',
	'document.delete': 'document',
	'document.append': 'document',
	'document.prepend': 'document',
	'document.insert_after_heading': 'document',
	'document.move': 'document',
	'document.copy': 'document',
	'document.restore': 'document',
	'document.review.confirm': 'document',
	'brain.quick_capture': 'document',
	'brain.journal_append': 'document',
	'attachment.upload': 'document',
	'collection.create': 'collection',
	'collection.delete': 'collection',
	'collection.permission.upsert': 'collection',
	'collection.permission.remove': 'collection',
	'collection.maintenance.change': 'collection',
	'tag.permission.set': 'tag',
	'tag.permission.remove': 'tag',
	'comment.create': 'comment',
	'comment.delete': 'comment',
	'required_document.create': 'required_document',
	'required_document.delete': 'required_document',

	// Identity & account
	'account.deletion_requested': 'user',
	'account.deletion_confirmed': 'user',
	'account.email_change_requested': 'user',
	'account.email_change_cancelled': 'user',
	'account.email_changed': 'user',
	'account.export_downloaded': 'user',
	'auth.login_failed': 'user',
	'auth.operator_link_used': 'user',
	'auth.step_up': 'user',
	'auth.step_up_failed': 'user',
	'mfa.enroll': 'user',
	'mfa.disable': 'user',
	'mfa.admin_reset': 'user',
	'mfa.operator_reset': 'user',
	'mfa.backup_code_used': 'user',
	'mfa.regenerate_backup_codes': 'user',
	'mfa.verify_failed': 'user',
	'passkey.register': 'passkey',
	'passkey.rename': 'passkey',
	'passkey.delete': 'passkey',

	// Users, groups & team administration
	'user.sign_in_unlinked': 'user',
	'user.suspend': 'user',
	'user.unsuspend': 'user',
	'user.update_system_group': 'user',
	'group.create': 'group',
	'group.update': 'group',
	'group.delete': 'group',
	'group.add_member': 'group',
	'group.remove_member': 'group',
	'group.set_capabilities': 'group',
	'invitation.create': 'invitation',
	'invitation.revoke': 'invitation',
	'team.update': 'team',
	'team.delete': 'team',
	'team.ownership_transferred': 'team',
	'team.mfa_enforcement_enabled': 'team',
	'team.mfa_enforcement_disabled': 'team',
	'team.maintenance.change': 'team',

	// Credentials & integrations
	'api_key.create': 'api_key',
	'api_key.revoke': 'api_key',
	'api_key.set_restricted_mode': 'api_key',
	'api_key.set_collection_scopes': 'api_key',
	'api_key.set_document_override': 'api_key',
	'api_key.remove_document_override': 'api_key',
	'api_key.ownership_transfer_initiated': 'api_key',
	'api_key.ownership_transfer_accepted': 'api_key',
	'api_key.ownership_transfer_cancelled': 'api_key',
	'oauth.authorize_consent_shown': 'oauth_client',
	'oauth.authorize_granted': 'oauth_client',
	'oauth.authorize_denied': 'oauth_client',
	'oauth.app_revoked': 'oauth_client',
	'oauth.token_issued': 'oauth_token',
	'oauth.token_refreshed': 'oauth_token',
	'oauth.token_revoked': 'oauth_token',
	'oauth.token_failed': 'oauth_token',
	'oauth.refresh_reuse_detected': 'oauth_token',
	'webhook.create': 'webhook',
	'webhook.update': 'webhook',
	'webhook.delete': 'webhook',
	'webhook.toggle': 'webhook',
	'folder_connection.create': 'collection',
	'folder_connection.revoke': 'collection',
	'folder_connection.sync': 'collection',
	// "Senden an" (Mechanik B): scopeless push endpoints + per-document send.
	'push_endpoint.create': 'push_endpoint',
	'push_endpoint.update': 'push_endpoint',
	'push_endpoint.delete': 'push_endpoint',
	'push.send': 'document',
	'push.auto_send.set': 'document',
	// SCIM (A3-M-11). Provisioning/group-sync are machine actions (actor = SCIM
	// token, actorId null + metadata.scimTokenId). Token create/revoke are human
	// admin actions (real actorId).
	'scim.user.provision': 'user',
	'scim.user.deactivate': 'user',
	'scim.user.reactivate': 'user',
	'scim.user.update': 'user',
	'scim.group.create': 'group',
	'scim.group.update': 'group',
	'scim.group.delete': 'group',
	'identity_provider.create': 'identity_provider',
	'identity_provider.delete': 'identity_provider',
	'identity_provider.disable': 'identity_provider',
	'identity_provider.enable': 'identity_provider',
	'identity_provider.update': 'identity_provider',
	'scim.token.create': 'scim_token',
	'scim.token.revoke': 'scim_token',
	'llm_config.create': 'llm_config',
	'llm_config.update': 'llm_config',
	'llm_config.delete': 'llm_config',
	'image_config.create': 'image_config',
	'image_config.update': 'image_config',
	'image_config.delete': 'image_config',
	'ai.chat': 'ai_config',
	'ai.image.generate': 'attachment',

	// Backup & restore administration
	'settings.audit_export_test': 'system',
	'settings.backup.download': 'backup',
	'settings.backup.offsite_set': 'backup_offsite',
	'settings.backup.offsite_clear': 'backup_offsite',
	'settings.backup.encryption_setup': 'backup_encryption',
	'settings.backup.encryption_rotate': 'backup_encryption',
	'settings.backup.uploads_mode_set': 'backup',

	// Gamification
	'gamification.toggle': 'team',
	'gamification.points_expiry_update': 'team',
	'badge.upsert': 'badge',
	'badge.delete': 'badge',
	'point_rule.upsert': 'point_rule',
	'point_rule.delete': 'point_rule',
	'points.admin_award': 'user',
	'points.admin_reset': 'user',

	// Storage quotas
	'storage.team_quota_update': 'team',
	'storage.user_soft_limit_update': 'user',
	'storage.notice_reset': 'user',
} as const;

/** The closed set of audit action verbs. The only thing the audit log accepts. */
export type AuditAction = keyof typeof AUDIT_ACTIONS;

/** The resourceType an action is recorded against. */
export type AuditResourceType = (typeof AUDIT_ACTIONS)[AuditAction];

/** All `[action, resourceType]` rows, for the docs page / introspection. */
export const AUDIT_ACTION_ENTRIES = Object.entries(AUDIT_ACTIONS) as [
	AuditAction,
	AuditResourceType,
][];
