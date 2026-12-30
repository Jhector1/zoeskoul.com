"""V20E21 source-derived constants only. Never used as host observations."""

CANDIDATE_EXPECTED = {
    'activation_authorized': False,
    'activation_blockers': ['ACCOUNTS_PAYMENT_COORDINATED_ACTIVATION_REQUIRED'],
    'branch': 'main',
    'images': {
        'accounts_image': 'ghcr.io/jhector1/zoeskoul-accounts@sha256:e4be16f41ae762abc56c966e87e355a2a7190e38c2d8cff76a2ee1660747e826',
        'app_image': 'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:55cf121f0a071b4feecc3c8641e60a11236daf58e3ada94cbe8183b7b179b79e',
        'payment_image': 'ghcr.io/jhector1/zoeskoul-payment@sha256:56e253b477a4ce0888605cdc44d3239fd3fff7fd5a8d8bc35a5832304846611d',
        'signer_image': 'ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:dad05e8ead350de24a97616cba004c6449d178dba5ff5461752e030a7cfe2b25',
        'web_image': 'ghcr.io/jhector1/zoeskoul-web@sha256:4bcc478f0997365e6f2802deb6964af344e4bb1b0d7542950ad855c7dcfa8064',
    },
    'kind': 'accounts-payment-production-build-candidate',
    'payment_build_origins': {'builder': 'https://build.zoeskoul.com', 'website': 'https://zoeskoul.com'},
    'phase': 'built',
    'revision': '43257ab4e83634aa64b54c17fed819cbf3ffa6aa',
    'run_attempt': 1,
    'run_id': '52509413847',
    'schema': 1,
    'tags': {
        'accounts_image': 'ghcr.io/jhector1/zoeskoul-accounts:43257ab4e83634aa64b54c17fed819cbf3ffa6aa-coordinated',
        'app_image': 'ghcr.io/jhector1/zoeskoul-zoebuild:43257ab4e83634aa64b54c17fed819cbf3ffa6aa-native-hmr-coordinated',
        'payment_image': 'ghcr.io/jhector1/zoeskoul-payment:43257ab4e83634aa64b54c17fed819cbf3ffa6aa-coordinated',
        'signer_image': 'ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer:43257ab4e83634aa64b54c17fed819cbf3ffa6aa-coordinated',
        'web_image': 'ghcr.io/jhector1/zoeskoul-web:43257ab4e83634aa64b54c17fed819cbf3ffa6aa-zoebuild-coordinated',
    },
    'workflow': 'build-zoebuild-image.yml',
}

RECEIPT_PATHS = {
    'V20E11': '/var/lib/zoebuild-deploy/v20e11-runtime-inputs.1ediw9r5/receipt.json',
    'V20E13R': '/var/lib/zoebuild-deploy/v20e13r-render._vfvlqa_/receipt.json',
    'V20E14R3': '/var/lib/zoebuild-deploy/v20e14r3-cutover-plan.jf0ytqg8/receipt.json',
    'V20E15R': '/var/lib/zoebuild-deploy/v20e15r-final-preparation.r7_2we_r/receipt.json',
    'V20E16': '/Users/admin/zoe-private-backups/v20e16-_yon2w33/receipt.json',
    'V20E17': '/var/lib/zoebuild-deploy/v20e17-rehearsal.xNQPPLgX/restore-receipt.json',
    'V20E18': '/var/lib/zoebuild-deploy/v20e18-rehearsal.3P9canH1/restore-receipt.json',
    'V20E19A': '/var/lib/zoebuild-deploy/v20e19a-readiness.yddc6xks/receipt.json',
    'V20E20R2': '/var/lib/zoebuild-deploy/v20e20r2-role-rehearsal.P452Saj4/restore-receipt.json',
    'V20E9': '/var/lib/zoebuild-deploy/v20e9-candidate.7yxqvcn4/verified-candidate.json',
}

CONFIRMED_PLATFORM_WRITERS = [
    '/zoebuild-web-zoebuild-1',
    '/zoebuild-web-zoebuild-generation-worker-1',
    '/zoebuild-web-zoebuild-hosted-renewal-1',
    '/zoebuild-web-zoebuild-private-authority-1',
    '/zoeskoul-social-challenge-scheduler',
    '/zoeskoul-web',
]

REQUIRED_TRUE = {
    'V20E16': ['off_host_backup_verified'],
    'V20E17': [
        'exact_backup_restore_rehearsed',
        'role_baseline_verified',
        'financial_preflight_passed',
        'clone_cleanup_verified',
    ],
    'V20E18': [
        'exact_backup_restore_rehearsed',
        'role_baseline_verified',
        'financial_preflight_passed',
        'clone_cleanup_verified',
        'candidate_migrations_rehearsed_on_this_snapshot',
        'financial_fingerprints_unchanged',
        'payment_role_audit_passed',
    ],
    'V20E20R2': [
        'exact_backup_restore_rehearsed',
        'role_baseline_verified',
        'financial_preflight_passed',
        'clone_cleanup_verified',
        'candidate_migrations_rehearsed_on_this_snapshot',
        'financial_fingerprints_unchanged',
        'payment_role_audit_passed',
        'proposed_actual_login_role_audit_passed',
        'direct_acl_repair_rehearsed',
        'explicit_membership_inheritance_rehearsed',
        'clone_two_domain_enrollment_passed',
        'clone_postflight_passed',
    ],
}

REQUIRED_FALSE = {
    'V20E11': ['activation_authorized'],
    'V20E13R': [
        'activation_authorized',
        'generations_selected',
        'webhook_secret_verified_at_target',
        'webhook_destination_changed',
    ],
    'V20E14R3': ['activation_authorized'],
    'V20E15R': [
        'activation_authorized',
        'generations_selected',
        'writer_drain_verified',
        'backup_restore_rehearsed_for_this_snapshot',
        'off_host_backup_verified',
        'webhook_destination_changed',
    ],
    'V20E16': [
        'activation_authorized',
        'writer_drain_verified',
        'restore_rehearsed_for_this_snapshot',
        'role_password_verifiers_included',
    ],
    'V20E17': [
        'activation_authorized',
        'writer_drain_verified',
        'candidate_migrations_rehearsed_on_this_snapshot',
    ],
    'V20E18': ['activation_authorized', 'writer_drain_verified'],
    'V20E19A': ['activation_authorized', 'writer_drain_verified'],
    'V20E20R2': [
        'activation_authorized',
        'writer_drain_verified',
        'production_login_passwords_verified',
        'production_grants_applied',
    ],
    'V20E9': ['activation_authorized'],
}
