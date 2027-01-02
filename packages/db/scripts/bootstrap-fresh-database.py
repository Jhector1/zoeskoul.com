#!/usr/bin/env python3
"""Fresh local database only; never repair or migrate an existing database.
Historical migrations are immutable. This reviewed manifest is intentionally
pinned; update and rehearse it when a new migration is added.
"""
import argparse, hashlib, os, re, shutil, subprocess, tempfile, sys, json
from pathlib import Path as P
from urllib.parse import urlsplit, unquote, urlunsplit

MANIFEST = {
    '20251225123602_practice_backend/migration.sql': 'bccfdf868ed0fd7665143ee9f3c39b3ce993fea80c443040336c86a445bc8b7d',
    '20251228210050_add_assignments/migration.sql': '3b9172efa734e48dce7c29ca3a8aee35a0159789026d687bd25e7712a2618d89',
    '20251229020950_add_auth_and_subscriptions/migration.sql': 'fc9120965edae032bf14be8897c1ef0c02e6f40c1399026c93059cd8e5632fe3',
    '20251230104759_add_modules_topics_meta/migration.sql': '000f9281f15adc86a27dc4bd3d6e65b4f0e3dd106b35182c66089af070110a2a',
    '20260107074745_add_linear_systems_topic/migration.sql': 'af7711b3f2501f0f58e42e9a479cc801e4a572e37399acc817fb05ef1b1ac9e6',
    '20260107205221_add_vectors_part2_topic/migration.sql': '633ecef85a60af577e581f03b28fa63d261c62af39627a799761d1ad666aff97',
    '20260108162106_add_vectors_part1_topic/migration.sql': '46f263eaf573b7141b5b8f6514929797c5350c74eb2ddffbc7ccc261bbac13f8',
    '20260114141158_scalable_topics/migration.sql': 'c0f4e9c1f6fab19ea01660a0ba9e704363d733e3c1c63bb148ad7be4c2be400b',
    '20260114222733_add_topic_genkey/migration.sql': '8955819a2d265a8ab5e037b110432be42c78640b71bd3ddd74f9126b7fb8135a',
    '20260116200222_add_matrix_input_kind/migration.sql': '534bee12dad8b19acf69695e4f0e5be698af5f17c6172d5dcc9c5805db00192d',
    '20260126015926_add_practice_subjects/migration.sql': 'c68f324a638b8cd1ddaca5d0c5af8e1b4cadd2b21978dfff96ff36ab9ac2685b',
    '20260129072047_add_code_input_kind/migration.sql': 'bc8b51ca79553e3621f4c2e1e3706adabb40cddcb3bce710aa29494d36f1113d',
    '20260130063131_add_review_progress/migration.sql': 'f73e971bb54f9693f31392b62b7d4d18538e1286bd1e947e7f3334f25549dd31',
    '20260130063940_add_review_progress/migration.sql': 'd3bb55c85e304e2ebe1fbaac1a8a12ed0baadeecf758584ca8f65bf1e2ce63cf',
    '20260130074333_add_review_quiz_instance/migration.sql': 'e5731db678d25ee8b38be84f8a7a49755ef3d5358085e5fd97e2d4909ac0f7cd',
    '20260202053319_add_module_id_to_practice_section/migration.sql': '5d1596fc4861cc03c4ad48a75ea9fe6745c639c5bbe8c3a0d9e7d2c196b9cd32',
    '20260202213607_add_practice_session_return_url/migration.sql': 'a9201f65b2c43cd22b696da1bc669d3d8d0d6f6e3be128df2ee607030c28cf86',
    '20260203071011_add_subject_image/migration.sql': '3d3f789e0966813cfb6158be8dbb9af6e8a0d555269049de5702dfd00097396a',
    '20260205171916_add_new_practice_kinds/migration.sql': '12ffb5f7a29ce7dda72d1db26e8a49c5498f13e8df9d842e04ee0092b59391c9',
    '20260207203013_add_stripe_event_idempotency/migration.sql': 'c0973966482c19eb360ba0c57edfe56f923958547d35f56e5b35e1170d90dd4a',
    '20260211221938_add_practice_module_meta/migration.sql': 'c91fdc5bd040a424d392627b05dcfd4615d05c0fd7f45b8605995894fb5d077e',
    '20260212200523_add_user_roles/migration.sql': 'd12926363abec8af87a4d32274a9c4a137a443ee8be4063bc7af92b4e652cf9b',
    '20260215183931_add_course_certificate/migration.sql': 'bee0951adc7a160311b091dfee6cd120080f28489387080329fcf31227d983d6',
    '20260222011502_practice_purpose/migration.sql': '21be1546a7974acf3bc7b5829c97382450a78849111f93e428950e991699f818',
    '20260222033301_add_prefer_purpose_to_practice_session/migration.sql': 'f42b609e35b0666e63c151778d6b62c4c31863b3c21a8199b4e34fd4fb06ab75',
    '20260222185510_tool_docs/migration.sql': '5517dee9ed47975da7c3eb0fc05f0edb347fa8c7e651121d320db6e06a40683d',
    '20260222195828_subject_enrollment_access_grant/migration.sql': 'a0963fc3ba711b0fe7aef0c8fc7ae9c78f633bd73cc0ff7d481c2868c2ceb0f8',
    '20260223082835_add_sentence_kinds/migration.sql': 'e087d00f151add1b03753fcea85084fd8a7243b0f7970c97b1399e26a7d6f959',
    '20260227174734_access_policy/migration.sql': 'e162c48d4724988255cfca0c8a3342395150c107b36ad89a7287fd44fa760893',
    '20260306042319_add_subject_status/migration.sql': '6d39b313038c985c3193bcc93ccedca01b8c1ff6fc79ed4c4a1f268e78c8632b',
    '20260311233047_add_onboarding_profile/migration.sql': '467f5bf75e7164358f46d741bbeeec675acf143e3942cc957b409e506d64714d',
    '20260312014823_add_practice_session_mode/migration.sql': 'ae3964e0b65af6a5ddfaa2c4e28cbc7e5e446fdbf39abfc67936e35bb8744f23',
    '20260313201438_practice_api_perf_indexes/migration.sql': '8959962d062f534d6eb2b0e40aefeafc1b18ad7ec1738d9d6213b4998bd39e74',
    '20260323172028_add_code_projects/migration.sql': '36ef093ffb67c7aac7bce872f837d4c59e40c5b04a447b9d9c012389d0338010',
    '20260331165423_add_practice_help_policy_and_events/migration.sql': 'f8aeff3d727ea4d24c421dc21015cde0e150c5b3d8fdd7d796fd603123f020d5',
    '20260412175228_add_gamification/migration.sql': '049fbbc8ac4967afee41f5c500e9ee31d9c339f89d261a1156cfa2a7882365d6',
    '20260428190500_add_practice_catalogs/migration.sql': '021791d41b364530679c44b28752fb33c66d46190e97e0b7183c68d554822294',
    '20260705010000_add_practice_experience_enum_values/migration.sql': '6926c2883082c4b6b1f0e9613370728e22403972173424f071184769e5565e43',
    '20260705010100_practice_experience_modes/migration.sql': '93136d8a2603545663b3a3c26e63931ab2687beda8daa69d975c2888257a35c8',
    '20260708120000_add_practice_challenge_links/migration.sql': 'ecb38037c30b5c8c99491fb8a32ab93ef8224065e3c895b540a69d45c2bbf665',
    '20260723070000_private_course_delivery/migration.sql': '1aeccc9807a46817bfb8663fc66e7592923d9405dfbb6a31f361db8c753280a4',
    '20260723153000_private_tutoring_sessions/migration.sql': '8d93b0ec560dd417e18310ab32e8d55bb9a5eb257e1a6930cf697f933bd5f819',
    '20260723200000_learning_assignment_invites/migration.sql': '7bb4aea839f1efd6703286b3716a00d2fdc22a122328969c282c0eb1c9eb52c7',
    '20260723213000_tutoring_session_invites/migration.sql': 'debebcb2c33fc97bf7003cdefd8d57345e771aa18fb3652af015992736b649ec',
    '20260724045456_production_hardeing/migration.sql': 'db4cc8e5b3660dce2f1fb697d82e3a6188586c95f5ae9d5e6cc27fa58fb425ac',
    '20260724050000_tutoring_production_hardening/migration.sql': 'ca8b350e6aca2b991e47e2ddc2cbf927082f491ed9668e3783ab7b4417eb42d2',
    '20260724050100_fix_tutoring_document_index_order/migration.sql': 'ab39cf8697ab661b7205ecd699ae9fe0e61f372072105d5c2542431e22292dcc',
    '20260725223000_tutoring_invite_lifecycle/migration.sql': 'cff264e16488764ea7876fcd34703fbbfb1a3ed80e89f386a834228a90be3413',
    '20260726133000_user_marketing_preferences/migration.sql': '745d11ff8ed5faccceff430ce220d835b3261733c17e09ff69e58a050805f280',
    '20260726150000_marketing_provider_abstraction/migration.sql': 'acf78ca99c379a5ac23732a9b0a8bfdfc2aaa4c118c091da92c44b3c063ab530',
    '20260727160000_add_pseudocode_input_kind/migration.sql': '08915ed48839c8d4218390dce8e7b3a678d042af53af9fd6a3ae837f3b031786',
    '20260731120000_add_user_preferences/migration.sql': '2a7c4304e75aaecd25111ef15754188eacd382c78ac118f294970d9bd46997a4',
    '20260806230000_stripe_event_processing_state/migration.sql': '3d4fb6b59c2a709144ee94b820e2a806e27ccd1145b303cb580918d6b763570c',
    '20260807023000_billing_checkout_reservation/migration.sql': 'd0f4b8e9c3045596109979c0c1eecb2765431a6a070680b17b34d3439fbbc2e7',
    '20260807080000_normalize_subscription_period_end_sentinel/migration.sql': 'fc32dffb87c0e9eee00e238831f3e4b9be7043dece7822837a015350ff7526e7',
    '20260817024000_add_practice_purpose/migration.sql': 'e2175e73daee9a3c9a19cc20a4e73d8e4eee10d473d6e27b63d96b8ec0b38108',
    '20260822150000_billing_promotion_campaign/migration.sql': '7b0670a006d9c5be7e5413f45fcf7a477eb5467873a81fd40da9c91d8cb068e7',
    '20260823044500_billing_promotion_coupon_duration/migration.sql': 'aeaf532d9c087898b98df854c192a00e377580ed95ff2565af5f5dc12db1b8e4',
    '20260827190000_tutoring_commercial_foundation/migration.sql': 'e60f0c1deaac47f1bcde3857c6eb29edc5cdec0fc056ef5de64f49ee92edf01c',
    '20260829045500_tutoring_teacher_availability/migration.sql': 'cd825d36bd0603df7c1fa5fdf2e8eef0fb219435cc10220a10b502ab66979c7b',
    '20260830224500_tutoring_credit_refunds/migration.sql': '75cefb38fec92feb986949021eeb3e41525c9368de5a69ff0efd3a703628c2f2',
    '20260831183000_student_campaign_foundation/migration.sql': '67b188ad971f8f72029af4155e06bff0d12cf5e71e00483d8bc6ed963b3f795c',
    '20260831194500_student_campaign_in_app_only/migration.sql': '48261bf22e108a573fcc45d3dc443db6e7fd10da7b98247135b91573221f1a59',
    '20260831203000_student_campaign_dont_show_again/migration.sql': '2a84fecd5b28b0dbcd96cba9c57bae3163d6435e7beb582d2c5d6119459b2921',
    '20260902193000_add_learning_organizations/migration.sql': '2b0ae8d190c539389b126a0b4fd7ec573f1eabcf9c55c25dd4f51f5686267ea1',
    '20260903022500_add_learning_group_invites/migration.sql': 'a00052e715db34dabac0e1d6d10b75f710b9bc5ed7dd4c3a7973d4adf71333d2',
    '20260903162000_add_learning_organization_invites/migration.sql': '18648140eca12ecfa8d38cfd1d4f54a08d7fb62e5455fde00ce20634a4f2a9ca',
    '20260903190000_add_learning_announcements/migration.sql': '3e0b4b8b4506f5bcf9c5afce71d3942d4db1b6ea83e3e61428324e2ac262c32c',
    '20260904120000_add_learning_organization_course_access/migration.sql': 'ac3d669f1fcfc7c4f0e0606baae59014cfda36c0dfede808f61b9c2342c2dd7f',
    '20260925170000_public_challenge_social_automation/migration.sql': '900d474cf9726af4676d3dc3f6d85338a03f886d28d75596d0ca5d40b0f388d6',
    '20260929230000_add_language_audio_auto_play/migration.sql': 'd4a6161dc7037f2e725cbd60d941e27eebab9d57d0a6d2eacb8f84449f21cdb1',
    '20261002030000_public_challenge_x_oauth/migration.sql': 'd28d851ff2dc4eead08faf2dfcee23437c4bd515fdcbee39869bd5d07de20a5e',
    '20261006043000_learning_group_lifecycle/migration.sql': '69a5ca63c2a095b2be2a4cf78d7995c89d1f056610c5df81d20b8e38cfc56bfc',
    '20261007230000_public_challenge_subject_rotation_email_automation/migration.sql': 'fb93b9eff48f132f938d1db3635e91e599444aab3dca90f4f987ba4a276db089',
    '20261008013000_authenticated_department_onboarding/migration.sql': '5d0d871f44188ac7408972655100dab293ea836732ff352fb1e6054647a78094',
    '20261008160000_public_challenge_scheduled_occurrence/migration.sql': '8fd8a14aa63366806c1e2efd4ac27173e2b13e4f39db4c26cf9bac247f5d2757',
    '20261009070000_public_challenge_social_threads_reddit_tiktok/migration.sql': '959c612afc6a046f5d7cdf27b08c899074bf0fa55003afecffc296d4692a5cc1',
    '20261014212500_zoebuild_foundation/migration.sql': '3ae0415ad94e0d38ececb6ba2fa9dbb4ba0677224972ce81252decdc252223f0',
    '20261015063500_zoebuild_build_ai_feature_grant/migration.sql': '0abb9241918f8cbf02a61e75f8d356887736d6d20093238e7e485cd232aa2aab',
    '20261015213000_zoebuild_compiled_artifact_store/migration.sql': '4838a5a3aea5d110d68c7574fa106b074fc687633730c2393328df65ad43ee7a',
    '20261016175000_zoebuild_native_commerce_foundation/migration.sql': '86a576d4a3d6c37151281a3ae87bcc55809a9e64ffb0a907fe500ad8ab5e0680',
    '20261016184000_zoebuild_commerce_cart_token/migration.sql': '8c12fdd860cbdc23061e28ecee756a5ff92415285249345fe4ba90785b06b6c8',
    '20261016194500_zoebuild_commerce_provider_foundation/migration.sql': '7ddd79a2cfe05bffd5a09e1296314b547a9d40c768d14486e47b1592f87f13d7',
    '20261017023000_zoebuild_build_secret_vault/migration.sql': '34e3ab373dbf7e4b6bc5d75e842007b944ec941bdfd4342df2201562b2c18473',
    '20261017064000_zoebuild_commerce_inventory_reservations/migration.sql': '490d660a2f34f77514b14552c7ee57991a523945917907fd8d6203636fc208a7',
    '20261017161500_zoestore_explicit_provider_connections/migration.sql': '83c7dcd01db7e5c6a85f1d0f1390ad3f054efaee65d1f63541fc85a1f41b3ad9',
    '20261017203000_commerce_external_cart_handles/migration.sql': '8664630c1e19e220195e886bec171d072ccd8db4e90d1116b08bd737b3c9a6c5',
    '20261017213000_shopify_oauth_callback_and_refresh_leases/migration.sql': 'b6da4d5c7f2b4cbb71578dec6385b7753577a363345c69c12d68243a9e837fe1',
    '20261017224000_shopify_storefront_private_credential_ref/migration.sql': '1c5d81315ee3fb069814c5657f8a3542e5d97241aebb423dedc9393fc807f352',
    '20261019003000_zoebuild_ai_edit_feature_key/migration.sql': '35963345e5beb10e1d8b88b9549cf9bd866fde555c68d71032a2a0bec97065bf',
    '20261019073000_e16c3_ai_credit_ledger/migration.sql': '353fb819642b616e1f6b4774088ece1b96921943cf5a900a51b85aa5a4f3a750',
    '20261019164500_e16c4e1a_ai_charge_reconciliation/migration.sql': '897409f84fdca7d3d59de547ae1f323aa8ff8a030f705943615005a704670494',
    '20261019213000_e16c4e1b1_ai_reconciliation_evidence/migration.sql': '0c82d7f796e37a96ee045bda6a5fa3ed7ba697245b9998d0016080b0f6692c11',
    '20261019224500_e16c4e1b2b1_provider_request_identity/migration.sql': 'f1661936b09e575c568a97f6a8736affa57985e5d32620261447d8ae329f5aa5',
    '20261019233000_e16c4e1b2b2a_trusted_provider_receipt/migration.sql': '870bf6ef2036af688f57dde9cf303b9c3aba26a25494abe961f2e26d21e049bb',
    '20261020013000_e16c5a2b_durable_credit_checkout_attempt/migration.sql': '3fcd74c7700fca24b75a97909a19f1d2d73c1dcd0d69838d37729a3ea20d6339',
    '20261020022000_e16c5b1_stripe_payment_risk_freeze/migration.sql': 'f8ed5f9fe14cbbd83e4bc63a2c45bb725db64394af767ba7ecada3698bbdf7c8',
    '20261020030500_e16c5b2a_refund_reversal_accounting/migration.sql': 'e5b2152af57b5867a9251e9b058f39aed8a407d9cd877accbb9295b09ba93687',
    '20261021040000_platform_subscription_product_owner/migration.sql': '6d66443c4ab9577c1647d4d3073e37e171456fe79fcdcfaab3b67b4233fe34f8',
    '20261023180000_v12j8d_ai_credit_refund_quantity_conservation/migration.sql': '4115f35854646d0ba8f0148e700c289009087ad943bd6f7e3bd47fce19743a0b',
    '20261023210000_v12j10a_ai_credit_result_journal/migration.sql': '072301e462e12e6ef7f2e4dceb76d57e5a70c304e1bc7fa17f0cde74abc38f68',
    '20261024011500_zoebuild_chat_history/migration.sql': '0e90db02b2b67b90d859997bdd99c4585d971ea859c50314f2fe71a32bc92b25',
    '20261024190000_v12j28_custom_credit_checkout_snapshot/migration.sql': '23cc098849efac4ebef18c2ed705529f4ac2849913b6bc8cf7474a91eed9e849',
    '20261028170000_zoebuild_version_scoped_chat/migration.sql': 'acf5933a0c989489deb1ba5355121cc2fd0698b35e87e7fe4a80638603895217',
    '20261109190000_zoelearning_cloud_create_idempotency/migration.sql': '984ad1943e16bbee3d2d0bc963416b2b64991714c77057fa10ec66f61f86d2ce',
    '20261117120000_zoebuild_development_preview_read_grant/migration.sql': '8e3f9c80ad808a78b4bfea33f8fedb89ba0971e497a9a9d6849c4c36fc6d055d',
    '20261120173000_zoebuild_media_catalog/migration.sql': '24d30cfe96f6e2680651f81504a39be67acc892f5862bdcadc5f543f0d600c9c',
    '20261120213000_zoebuild_ai4b4e2c_managed_binary/migration.sql': '87017f6a34e754b6f74956d882d6e23b1217f3c6e594da948482b68171e767aa',
    '20261124100000_zoebuild_hosted_hostname/migration.sql': 'de694d82859bd84d0a2548e82cbe1c2f271bf789ba6cebd93fe371b1e4c0ef33',
    '20261125180000_zoebuild_hosted_activation_selection/migration.sql': '410cca76463f4553867147c54bf59451b31aeb6e97e57d20949b430056760487',
    '20261125190000_zoebuild_hosted_publication_operation/migration.sql': 'd366b2aecd9bc859d98c85467c87398975efa6f542aac7b84f9cd0dd2355b08a',
    '20261128060000_zoebuild_media_generation_pilot/migration.sql': '56d9ffa2682c507f741860345cbaa4d3ca8aa9bfd49a5a444f485a690d4d555a',
    '20261128070000_zoebuild_video_job_lifecycle/migration.sql': '55249ef57eb5dd0375c5e6ca00ddddb0689866962ced491b61d697f1bc946e39',
    '20261128080000_zoebuild_video_failure_codes/migration.sql': '6be52215cd597b8b84ad916082250417abbac9388e7c6d7a195eca8d5d8dd496',
    '20261128090000_zoebuild_media_pilot_quota/migration.sql': '03c36c23a3dcf34a978cb1518f6edc4e902aeb8867cd40ca5591d83e3c2fcdf8',
    '20261128100000_zoebuild_video_import_stage/migration.sql': 'b40dfe6c7c520742a32ff655174be1b387736692ab55fc8416e67d241e176d90',
    '20261128110000_zoebuild_media_variants/migration.sql': 'a30d96de42e72a131060ed8a1bb45d18ca3178aab0b323c99e5cba8f26d370bd',
    '20261128120000_zoebuild_media_optimization_attempts/migration.sql': '08a5ec25eca7f4d91bfa0b16c106014cb17958e3f9281668ef23f91cdd902c62',
    '20261128130000_zoebuild_managed_variant_pins/migration.sql': '3b07d39082bfa70197186f674e808a56850780edda6f5f6032d472aff770878b',
    '20261130190000_platform_resource_capacity/migration.sql': '4cace130fa2d1204b2222b18ecd2ff7bf56352056d90f6266076a99cc5f7e5c8',
    '20261130193000_managed_binary_resource/migration.sql': 'd2f634c3a5216ecd02775129fd0039c1eaab9f37c0c75bc11b7b43287f02c3f6',
    '20261130200000_builder_catalog_revision/migration.sql': '203bfc628c618e718e2925645cf72b6b5fd0b21aaae2ee65af7c8f4f78e69eb5',
    '20261130203000_builder_catalog_price_binding/migration.sql': 'a2c1f7b0a7abf18f3e99c268a5ed1a35c30f449b5d0167baba7f3cfd09634551',
    '20261130230000_builder_period_payment/migration.sql': 'fb19637735d8ad4023f6d07b7528e857c38a41a2c3e6d721a901d0b015d4fe25',
    '20261201010000_builder_payment_risk_barrier/migration.sql': '1b104580b0148bb3cf5677b5d804f2563cb0cf1846b6deca566911c118dbf0c8',
    '20261201020000_builder_upgrade_payment/migration.sql': '79a0a7d1c89f3f3bd4072628b691b893171a880c99e3ba1a3d4725d101787592',
    '20261201030000_builder_upgrade_command/migration.sql': 'ca07a37366b7ef575656fa93b4d8b58761460c8539c2b42f6afdfe315a2ec8e4',
    '20261201040000_builder_free_monthly/migration.sql': '8c466fe53b56bdf71639d5a8574151586b0163165dadfef6ab5742bcf7868de7',
    '20261201130000_platform_capability_policy/migration.sql': 'f3c669930c5ed1592d5e189593a0a6942ae9e91656a801e939f1e31af986d6d9',
    '20261201150000_zoebuild_media_credit_binding/migration.sql': '31ab90746525ea9d3633605319ed9770079806dee558409ed41895c3b1befc14',
    '20261201160000_zoebuild_video_resolution/migration.sql': '060a7eb7b4116920473f876d9c7c12fb01d6ecb7fc83341981a36bdf805d902e',
    '20261202010000_zoebuild_agent_checkpoint/migration.sql': 'fe5b25bef7cf000d906ce711c9a89b69a614b1ffa55b8075ed1332e8cc9672a3',
    '20261202020000_zoebuild_agent_verification_pending/migration.sql': 'fb76a372a27e2c4fd444c196e8bf395f9a140f3869f538b60eb00c48394a02c7',
    '20261202180000_zoebuild_agent_continuation/migration.sql': 'd3481fac8abec03aebc1d0b6a9d4bd3d3ca0e8c173ce80a0f092f86b1b8a41c3',
    '20261202190000_zoebuild_retained_storage_meter/migration.sql': 'd4699f375db9857e557813611c01859fe0a417105d8281fe5c6618f192b446eb',
    '20261202200000_zoebuild_agent_media_pending/migration.sql': 'd4c36e75292d5a9da2326990da824e45ec46b1336cf925ae099d57da1be9432f',
    '20261203010000_zoebuild_agent_commit_outcome/migration.sql': '1d55d2e112035f1b4f6a2b2ca1ae384365763924d09263955749170b7add7ac6',
    '20261203020000_zoebuild_compact_committed_agent_checkpoints/migration.sql': 'b3ad010fb463486938b2b45417c809dec48c64919cd7a9ab19a06c9640aa1fa4',
    '20261204010000_zoebuild_durable_chat_activity/migration.sql': '9946dded89989a294f5c03cadc24b54ee674173d9b77661c4355648fcfcf7e24',
    '20261204020000_zoebuild_chat_lineage/migration.sql': 'a3b0ac634fad40777f7032f59e9d1945239ca301bf88efdad642b835bf7ecc1b',
    '20261204020100_zoebuild_chat_lineage_utc/migration.sql': '0d5ee5b4879fb3862418072dc6077eca5f0e0a8a66b9abf2c7304113d226e0e7',
    '20261204100000_zoebuild_native_application_data/migration.sql': 'f1122caec579cf646d5f49e02c3c62a76fdd6621b28850c76ab7f7a1b550dcbb',
    '20261204190000_zoebuild_retire_shared_application_data/migration.sql': 'ea7bc51c65c54871fc15c32bc56eff2a018c97210fa2802c4b7460d38ee64672',
    '20261204200000_zoebuild_independent_database_journal/migration.sql': 'e39caaa0c3a6986e665f536c5ce57e48ead2ce3104e19b6d1f7dc479ec0a47af',
    '20261205010000_zoebuild_verification_database_journal/migration.sql': '4a5e38b8670ae17ce0765cfe5bdea0c58d12db7efda94d7a876db6d6808b919f',
    '20261207120000_zoebuild_media_journal_ordinals/migration.sql': '2135fe4edadcc83af7a2d1bdd63cc73e294826f0d25475069c755984d0659b31',
    '20261207121000_zoebuild_retire_operator_media_admission/migration.sql': 'e3e84550bf62b26774ee23e0f365bd3c06d392b1cf090cb6cbc9aa36bf40d759',
    '20261207130000_zoebuild_native_preview_admission/migration.sql': 'd2778be6d9a57cfd3d6cbf2ae7e1b975706b2b67ecb9399d736faffa9f1a7195',
    '20261208174000_zoebuild_shopify_mutation_receipts/migration.sql': 'df8ea4b921dad0809988957a3da5ce0df6c24e7aa5a188baafa775372218fcb7',
    '20261210010000_zoebuild_initial_workspace_base/migration.sql': '7e65b61259ba10ab31c0ad935141e518f36869548f562ea82aa0f748dfc5e16c',
    '20261210030000_zoebuild_first_chat_lineage/migration.sql': 'eb73ba0b8acc723fff6d74bf94b2502181934c32596bbb92067ee0e82bbed1a5',
    '20261210190000_zoebuild_shared_connector_authority/migration.sql': '55e0615f8476358dba937dd9903b1b7d3fe08b2fe74ad3e30c2b6dd055c6578d',
    '20261210223000_zoebuild_generation_authority/migration.sql': '28969473a87f3767b3d7515d6da9c31fe721a2d6bd6f866b82d69df1816e328d',
    '20261211043000_zoebuild_candidate_commerce_authority/migration.sql': 'c2a78f8a4777ebc66a2b3012318b9b655ddf202485eabce2a26b58c1f99164a5',
    '20261211220000_builder_downgrade_command/migration.sql': '210524c93e104b5dd09ffc679e593acdecedf0651780df139c7241be353bc015',
    '20261211223000_zoebuild_production_database_journal/migration.sql': '4fab783361fdef3e4121217965559973aebf9fb6c328f35e96fe7bb104068dab',
    '20261212230000_zoebuild_preview_origin_resource/migration.sql': 'b26396f71c92fa573b526fa3bf4bfc755c175b7bb9a55858cff84bf83c625d90',
    '20261212231000_zoebuild_fly_origin_retirement_guard/migration.sql': 'bc3fa5f21e51436a9112ea66bebaa5dc2d4b11ef34ac4a2b1f0374654e942c0e',
    '20261213030000_zoebuild_fly_retirement_completion/migration.sql': 'ac751faf5b66ff84b716800c5fd67a37f17ebe00872f1aa62269a5e44f7bc2f5',
    '20261213130000_zoebuild_initial_verification_journal/migration.sql': '23362d1c00471bd9a5e3f871e8ab08a30429451642374f1b5c48dd47024fb7c4',
    '20261214060000_zoebuild_project_file_original_name/migration.sql': '21fe3f5419e51e3960b76881ad400214ab508baf9ebfe2c8eb4c79a2395be434',
    '20261214063000_zoebuild_project_file_organization/migration.sql': '635f9f1acf980754727e26d3420a8094cf58ce72cda267f3d81b2a9d9cfb9f60',
    '20261214070000_zoebuild_project_file_trash/migration.sql': 'bcf0aa189da6b5e92c188d14d2293ead6c1fd82f20c3e315083d42df6f61847c',
    '20261214173000_zoebuild_original_media_bigint/migration.sql': '1d2ccffb6421427614cc86e6b10cde97d3339f9f0b3c6ee2b06843e452db5181',
    '20261214180000_zoebuild_multipart_upload_journal/migration.sql': 'c94a94889eef382d6464af0cdf7cd58ee005195764f341f84c516ebcc78bd956',
    '20261214190000_zoebuild_multipart_cancel_and_reject/migration.sql': 'd156001b235b5fd4cd87feee96edaafc1f5aba346cdeaded3c5af45f580bd85c',
    '20261214200000_zoebuild_original_purge_fence/migration.sql': 'cff9979130b1cb3172c97945c4ef52f4ecb3c938db77602ad931ccc226588a51',
    '20261214210000_zoebuild_free_platform_publish/migration.sql': '244aaf512759088f96de8b4e6bc55898216b79ce87105db7f2b327277da2abf6',
    '20261214220000_zoebuild_v1_database_access/migration.sql': 'f4e03ab63929c9cf1ca808669e4783bdbab326ec12dc7616a052f2cf6a631352',
    '20261214230000_zoebuild_commercial_policy/migration.sql': '69be8b0d91329c2393a853f0f0f19c699303e57491e096a2e19bdfe39f88317e',
    '20261215010000_zoebuild_custom_domain_lifecycle/migration.sql': '2e71c4435a284e81583dfa4e11eae7f1bc3d1eb31132bf511da466467577bc49',
    '20261215020000_zoebuild_publication_supersession/migration.sql': '2e25c31f4a77ebeaadaf7747fdea3624fe549f17a0ac9cc6f080342f2b74954f',
    '20261215030000_zoebuild_folder_trash/migration.sql': '5cea21aa34156d48a78e198ff875bdd5388516468b518ff14d4013db4dec9c18',
    '20261215150000_zoebuild_custom_domain_pairs/migration.sql': '75919f60107df5f3758b86d6004805c101d6d333085a7d33ab482da86514a06e',
    '20261216134500_zoebuild_production_record_insert_receipt/migration.sql': '91c71ba7ea112a4efc024c7fcc86082614a85d85bffdbc3fd78945b360b30ef0',
    '20261216141000_zoebuild_production_record_rollback_outcome/migration.sql': 'be0ee16c89610b0e19b746dd79f63d46e3c8b1f68a82950189f2ac2b67b738d2',
    '20261216142500_zoebuild_production_record_transaction_proof/migration.sql': '926aa534e52b943f0db3d45f514a69eea655144287cc934aa3b7f5ed2b925d78',
    '20261216150000_zoebuild_native_seo_settings/migration.sql': '3a2fccded8d4d230a83974ccc86875dda940686d59d4db88fc9ebceb5c73abb2',
    '20261218110000_reviewed_legacy_subscription_history/migration.sql': '4d5f976af8218ef0132c2a9eea4d191371ec9d775e4483c067dfbe471914d359',
    '20261218233000_product_billing_identity/migration.sql': '13179eae627ccdec3d7814422867f3aeefcc64f48c4baf52b6a7c365022e7180',
    '20261220130000_zoebuild_domain_redirects/migration.sql': 'a80e09f93e339d3d876b874f3070e9300f97c652886cb6816faa42d14195c7d5',
    '20261221133000_zoebuild_admin_support_sessions/migration.sql': '28fe24855bef534231eb3424addb6daa29bf4f3a4245ff456fb11b2d9acf1957',
    '20261221210000_zoebuild_admin_support_cost/migration.sql': 'eaa8902c1045feaa68dd58ef367c39ed45fd2e457b0130742b93e1d92ca3f9d6',
    '20261222120000_align_managed_binary_size_policy/migration.sql': '93e972f5579e52f86a713244f442cd6da2531c387f06e406cf86fafb823c11e5',
    '20261223233000_zoebuild_hosted_bundle_identity/migration.sql': '194d2a3cba5a0a8cdcb955228d19b0f639bdd6be10730c59bb96304a7ac3e350',
    '20261225190000_zoebuild_generation_email/migration.sql': 'fa683b6d877a8f317a27d15ac9e472d7ac7edf9e0df8b32724f6c4b791c449e4',
    '20261225200000_zoebuild_source_linked_trash/migration.sql': 'b484fbcd7d26459e87d42276c9eab0dd2d0465619667636a185b9df78f1a5c47',
    '20261225210000_platform_welcome_delivery/migration.sql': '6cb09c363b1049f98ffde02dfbdd74438ebce150c2405e0f58dd7054707b78a7',
    '20261226140000_zoebuild_account_storage_measurements/migration.sql': 'dd32ee654f2cd92807366c4bd1f6e4d8d7441b17d1fea3221bef9119697fbe1e',
    '20261228090000_payment_authority/migration.sql': '8147d508f38c52825866ee13d6140f0cb5d0e3293f73237e3491798798892a25',
    '20261229090000_payment_fence/migration.sql': '1480c0b833d41caf3a45fe152f0bf64062acd672764aa3a7589ad4a89b86265e',
    '20261229120000_zoemail_foundation/migration.sql': 'acaab31b674b552625c99b4c91f2c280ff302d49b61c5ed2139605a605b2073b',
    '20261229130000_platform_business_access/migration.sql': '70c96104151289155d34924c3911103ef711d08759c4daccf92770f30f35bba6',
    '20261229140000_zoemail_business_inbox/migration.sql': 'fde5804a455479b1f38c242d0150f730b32734622ea3f2f8a5ff431ce884886f',
    '20261229150000_zoemail_applications/migration.sql': '98099b1fb04c7f197a6c686e4de2c3d82d9ed8017864a33c13875a99d113f8f7',
    '20261229160000_zoemail_studio/migration.sql': '9302c6ba1c2cc0e1e319ab823ba0576e8a1066fd5e021876409cfdda7d2924db',
    '20261229170000_zoemail_marketing/migration.sql': 'd8b881cb21332d69bd707607d6d7be97f02cdfd18232c4bcb8883ce361d7c2eb',
    '20261229180000_zoemail_campaigns/migration.sql': '12eb9fe86c63e6901eec14645c59a798400d859741c192ae511ffa23c53f1e7f',
    '20261229190000_zoemail_media_ready/migration.sql': '99c49edd8f552b1d53b1e195cb8a93c300c4f6026bf57cf52b127be5c7ebf299',
    '20261230120000_zoemail_project_and_browser_authority/migration.sql': 'af305e270f437f123d29a07e46edc595b5f6bf0f6ed10b488d62d09369f6181b',
    '20261230130000_zoemail_private_payload_refs/migration.sql': '3ea338ecdc52e2656784d3c90d90f470344cb434d3d160caf0a73e64d1f71b7c',
    '20261230140000_zoemail_submission_archive/migration.sql': '21d57091ee0cb314d9455383e3292e66afebf15b19fb4c5f9e384649ebc01031',
    '20261230150000_zoemail_publication_and_delivery/migration.sql': '7a4e8063ac9373ef3efae1bdafbab0273389f8d3791287539b133c499441b120',
    '20261230160000_zoemail_project_catalog/migration.sql': '5e550fe20cad374a8569a49c91b60258951e83f20547ec70625c97ecaac7cb61',
    '20261231100000_zoeai_attempts/migration.sql': '68d9130097e851bdeace45618a6ed892f6b7e3d386e6309f49137d6e7ccdb6d3',
    '20261231110000_zoeai_workspace/migration.sql': 'd9cd7436b1bdde4b058dcc3f6a96d398b573d06edab7edb3d3d1fc04c0f5f312',
    '20261231120000_payment_release_fence/migration.sql': '29ecc0922c14068007859ed7976884043860c9222d4031dfbbfb46184930ab9e',
    '20270101000000_zoestorage_v1/migration.sql': '948f4303fe57952db56bffcde657204cfcce88b173f2ea61587de00580f138fc',
    '20270101010000_zoestorage_mail_grants/migration.sql': '942ace9c76e9c7516159d3c419f58bc5cb78369b3fc18f47e8dc051c8d87161b',
    '20270101020000_zoestorage_original_inspection/migration.sql': '5371b93d50e44bb8c8b81c6cab48595600fe04b4c024dbdbbfe9db86c79c175e',
    '20270101030000_zoestorage_original_completion/migration.sql': '6ac15e55d72a101114a135d8916718cbc9283db74907812fc4d9999d852001a0',
    '20270101040000_zoestorage_original_writes/migration.sql': '50cfb104caf7cb2f48facec2317f1d7e6752d253120648472162bc770ea62134',
    '20270101050000_zoestorage_original_delivery/migration.sql': '5add986520b8a6e4aedccc808e14e8da434f7a58c0c7b44722cdc52f664dc119',
    '20270101060000_zoestorage_mail_inventory/migration.sql': '63d1034baf12ae5ba049ef59a51c6bfad24168caea6c6c349344951b068e8a13',
    '20270101070000_zoestorage_catalog_reads/migration.sql': '765e3191f3f0ef948dcc169ca88afa21d21c1d61a78aeec057f6a85b7596441b',
    '20270101080000_zoestorage_thumbnail/migration.sql': '4024646cd9875270c7b82edba9764dd96d0e23942a21cefe1501806eb06c2007',
    '20270101090000_zoestorage_publication/migration.sql': 'daa27aed599937c9ed66b7b87c1f3d74660e2a1a9888df57a414da5f54a8fa13',
    '20270101100000_zoestorage_buffered/migration.sql': '39c2890ca4d0e7c8bec4dd1aeaf933238c5034a029683f47b7decdfc44ccdfe4',
    '20270101110000_zoestorage_retirement/migration.sql': '0a386b7fd894d4949dbdf4b3e8d5fa7c084e1d13c62222c421763fbf7c0083bf',
    '20270102000000_zoehosting_nonce/migration.sql': '8058e5ccd58018d629e4f50fb4eae11f58c2a7c4652535a89045dd4270f80961',
    '20270102010000_zoehosting_authority/migration.sql': 'e08160b730bae646f7b83a461e581731d50a4ff77922f6b6de11e8c344fcc59f',
    '20270102020000_zoehosting_command_scope/migration.sql': 'a295f121df384362e3052b6d2dd23b2fa3ecf65d265542d7018e079b7d3c44bd',
    '20270102030000_zoehosting_database_binding_lock/migration.sql': 'fd9d32b196746a9d50a916b1af9d6093c029eed22c5d6292cd2d881e62a51d38',
    '20270102040000_zoehosting_delegation/migration.sql': '1983a7ca54b928f45a42ae92ef530dff59e52c2ff43cb5412296e6e736b49c44',
    '20270102050000_zoemail_activation/migration.sql': '2075011f445e481b52fc59ef5bc61582f484ec2e80aff8cf93ed8da49cc27916',
    '20270102060000_zoemail_directory/migration.sql': '96f4b86ad457d91922dc6666ee59716ed42877e5354400f034188372860649bf',
    '20270102070000_mail_plan_fence/migration.sql': '09dd1315ad7f228c4c64b76ae92b767b639870d17543b1f26d02292794181920',
    '20270102080000_mail_runtime_order/migration.sql': 'aa74610ade1ec50fc04a5853d2ed8febd516de9d4a9b6f10d110f54dc41a7f84',
    'migration_lock.toml': '99836963713b4f5b269ad49af0ed3d7b0b2e336115c2f92dc9ac683d139d0900',
}
EXPECTED_MIGRATION_COUNT=228
FAILED='20260724045456_production_hardeing'
NEXT='20260724050000_tutoring_production_hardening'
FIX='20260724050100_fix_tutoring_document_index_order'
OLD='TutoringSessionDocument_sessionId_ownerKey_moduleKey_cardKey_to'
NEW='TutoringSessionDocument_sessionId_ownerKey_moduleKey_cardKe_key'
ORIGINAL='TutoringSessionDocument_sessionId_moduleKey_cardKey_toolId_key'
SQL=f'ALTER INDEX "{OLD}" RENAME TO "{NEW}";'

def need(ok,msg):
    if not ok: raise RuntimeError(msg)
def digest(raw): return hashlib.sha256(raw).hexdigest()
def parse(url, db):
    need(re.fullmatch(r'(?:zoe_fresh_[a-z0-9_]{8,40}|zoe_billing_accept_[a-f0-9]{24})',db) is not None,'Use a unique new database name beginning zoe_fresh_ or an exact disposable billing acceptance name')
    u=urlsplit(url)
    need(u.scheme in ('postgresql','postgres') and u.hostname=='127.0.0.1' and u.port and u.path=='/postgres' and not u.query and not u.fragment and u.username and u.password,'Explicit loopback maintenance URL to /postgres required; no query options')
    user=unquote(u.username); password=unquote(u.password)
    need(bool(user) and bool(password) and not any(c in user+password for c in '\x00\r\n'),'Invalid credentials')
    return u,user,password

def migrations(root):
    files={}
    for p in (root/'prisma/migrations').rglob('*'):
        need(not p.is_symlink(),'Migration symlink refused')
        if p.is_file(): files[p.relative_to(root/'prisma/migrations').as_posix()]=p.read_bytes()
    need({k:digest(v) for k,v in files.items()}==MANIFEST,'Migration manifest mismatch; review and rehearse new history')
    names=sorted(P(k).parent.name for k in files if k.endswith('/migration.sql'))
    need(len(names)==EXPECTED_MIGRATION_COUNT and len(set(names))==EXPECTED_MIGRATION_COUNT and names[44:47]==[FAILED,NEXT,FIX],'Unexpected historical sequence')
    need('\n'.join(x for x in files[FAILED+'/migration.sql'].decode().splitlines() if not x.strip().startswith('--')).strip()==SQL,'Historical statement changed')
    return files,names

def bootstrap(root,db,url,psql,expected_system_id):
    u,user,password=parse(url,db); files,names=migrations(root)
    need(re.fullmatch(r'[0-9]{16,20}',expected_system_id or '') is not None,'Explicit expected local cluster system ID required')
    schema=(root/'prisma/schema.prisma').read_bytes()
    need(re.search(rb'datasource\s+db\s*\{\s*provider\s*=\s*"postgresql"\s*\}',schema),'Unexpected datasource')
    pnpm=shutil.which('pnpm'); need(pnpm,'pnpm not available')
    psql=str(P(psql).resolve()); need(P(psql).is_file() and os.access(psql,os.X_OK),'psql not available')
    # Do not load application dotenv or inherited service credentials.
    env={k:v for k,v in os.environ.items() if k in ('PATH','LANG','LC_ALL','LC_CTYPE','TERM','SYSTEMROOT','HOME','TMPDIR')}
    env.update(CI='1',NEXT_TELEMETRY_DISABLED='1',PGCONNECT_TIMEOUT='5')
    pgenv=dict(env,PGPASSWORD=password)
    argv=[psql,'-X','-w','--host=127.0.0.1',f'--port={u.port}',f'--username={user}','-v','ON_ERROR_STOP=1','-At']
    def query(database,sql):
        p=subprocess.run(argv+[f'--dbname={database}','-c',sql],env=pgenv,cwd=root,capture_output=True,text=True,timeout=60)
        need(p.returncode==0,'PostgreSQL query failed; no automatic repair or retry');return p.stdout.strip()
    need(query('postgres','SELECT current_database()')=='postgres','Wrong maintenance database')
    cluster=query('postgres',"SELECT current_setting('data_directory')")
    need(bool(cluster),'Could not identify cluster')
    system_sql='SELECT system_identifier::text FROM pg_control_system()'
    need(query('postgres',system_sql)==expected_system_id,'Wrong maintenance cluster system ID')
    def identity():
        need(query(db,'SELECT current_database()')==db and query(db,"SELECT current_setting('data_directory')")==cluster and query(db,system_sql)==expected_system_id,'Wrong target identity')
    need(query('postgres',f"SELECT count(*) FROM pg_database WHERE datname='{db}'")=='0','Target already exists; refusing all migration work')
    # CREATE DATABASE itself is an atomic additional existence guard. No DROP,
    # reset, or resolve is ever performed on an already-existing target.
    need(query('postgres',system_sql)==expected_system_id,'Maintenance cluster changed')
    query('postgres',f'CREATE DATABASE "{db}" TEMPLATE template0');print('CREATED_NEW_DATABASE='+db,flush=True)
    identity()
    need(query(db,"SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'")=='0','New public schema is not empty')
    need(query(db,"SELECT count(*) FROM pg_namespace WHERE nspname NOT IN ('public','information_schema','pg_catalog') AND nspname NOT LIKE 'pg_%'")=='0','Unexpected user schemas')
    dburl=urlunsplit((u.scheme,u.netloc,'/'+db,'schema=public',''))
    with tempfile.TemporaryDirectory(prefix='fresh-prisma-',dir=root) as t:
        cfgdir=P(t).resolve(); (cfgdir/'schema.prisma').write_bytes(schema)
        cfg=cfgdir/'prisma.config.ts';cfg.write_text('import { defineConfig, env } from "prisma/config";\nexport default defineConfig({ schema: "schema.prisma", migrations: { path: "migrations" }, datasource: { url: env("DATABASE_URL") } });\n')
        def materialize(selected):
            for p,b in files.items():
                if p=='migration_lock.toml' or P(p).parent.name in selected:
                    target=cfgdir/'migrations'/p;target.parent.mkdir(parents=True,exist_ok=True)
                    if target.exists(): need(target.read_bytes()==b,'Migration copy changed')
                    else: target.write_bytes(b)
        def prisma(label,*args):
            identity(); print('RUNNING='+label,flush=True)
            p=subprocess.run([pnpm,'exec','prisma',*args,'--config',str(cfg)],cwd=root,env=dict(env,DATABASE_URL=dburl),stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=1800)
            # Never expose the URL or secret in output, including encoded form.
            raw=p.stdout.decode(errors='replace').replace(dburl,'[redacted URL]').replace(password,'[redacted]').replace(u.password,'[redacted]')
            print(raw,flush=True);need(p.returncode==0,label+' failed; leave new database for inspection, do not retry blindly')
        def ledger(selected):
            identity();rows=query(db,'SELECT migration_name || chr(124) || checksum || chr(124) || (finished_at IS NOT NULL AND rolled_back_at IS NULL)::text FROM "_prisma_migrations" ORDER BY migration_name').splitlines()
            expected=sorted(f'{n}|{digest(files[n+"/migration.sql"])}|true' for n in selected)
            need(sorted(rows)==expected,'Migration ledger/checksum mismatch (including failed/duplicate entries)')
        materialize(set(names[:44]));prisma('first-44','migrate','deploy');ledger(names[:44])
        gate=f'''SELECT (to_regclass('public."TutoringSessionDocument"') IS NOT NULL), (to_regclass('public."{ORIGINAL}"') IS NOT NULL), (to_regclass('public."{OLD}"') IS NULL), (to_regclass('public."{NEW}"') IS NULL), NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='TutoringSessionDocument' AND column_name='ownerKey');'''
        need(query(db,gate)=='t|t|t|t|t','Historical preconditions not satisfied');print('HISTORICAL_PRECONDITIONS=PASS',flush=True)
        # Execute the dependency first, using its unchanged canonical name.
        materialize({NEXT});prisma('index-dependency','migrate','deploy');ledger(names[:44]+[NEXT])
        need(query(db,f"SELECT (to_regclass('public.\"{OLD}\"') IS NOT NULL), (to_regclass('public.\"{NEW}\"') IS NULL)")== 't|t','Index dependency postcondition failed')
        # Prisma now sees the original earlier migration as pending. Execute it;
        # do not synthesize ledger entries or rename migration directories.
        materialize({FAILED});prisma('execute-premature-rename','migrate','deploy');ledger(names[:46])
        need(query(db,f"SELECT (to_regclass('public.\"{OLD}\"') IS NULL), (to_regclass('public.\"{NEW}\"') IS NOT NULL)")== 't|t','Historical rename postcondition failed')
        materialize(set(names[46:191]));prisma('pre-mail-191','migrate','deploy');ledger(names[:191])
        materialize(set(names[191:202]));prisma('mail-202','migrate','deploy');ledger(names[:202])
        materialize(set(names[202:203]));prisma('platform-baseline-203','migrate','deploy');ledger(names[:203])
        materialize(set(names[203:]));prisma('platform-candidate','migrate','deploy');ledger(names)
        index_sql=f'''SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND t.relname='TutoringSessionDocument' AND c.relname='{NEW}' AND i.indisunique AND i.indisvalid AND i.indisready AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnkeyatts=5 AND (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(i.indkey) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=k.attnum WHERE k.ord<=i.indnkeyatts)=ARRAY['sessionId','ownerKey','moduleKey','cardKey','toolId'];'''
        need(query(db,index_sql)=='1','Final unique index invalid')
        prisma('migration-status','migrate','status');prisma('schema-diff','migrate','diff','--from-config-datasource','--to-schema',str(cfgdir/'schema.prisma'),'--exit-code');prisma('repeat-deploy','migrate','deploy');ledger(names)
        migrations(root)
        print(f'MIGRATION_CHECKSUMS=PASS ({len(names)}/{EXPECTED_MIGRATION_COUNT})\nCANONICAL_MIGRATION_NAMES=PASS\nFRESH_BOOTSTRAP=PASS',flush=True)

def selftest():
    parse('postgresql://tester:password@127.0.0.1:55433/postgres','zoe_fresh_test1234')
    parse('postgresql://tester:password@127.0.0.1:55433/postgres','zoe_billing_accept_'+'a'*24)
    for u,d in [('postgresql://x:y@localhost:1/postgres','zoe_fresh_test1234'),('postgresql://x:y@127.0.0.1:1/learnoir_db','zoe_fresh_test1234'),('postgresql://x:y@127.0.0.1:1/postgres','learnoir_db'),('postgresql://x:y@127.0.0.1:1/postgres?host=other','zoe_fresh_test1234')]:
        try:parse(u,d)
        except (RuntimeError,ValueError):pass
        else:raise RuntimeError('Unsafe target accepted')
    need(len([p for p in MANIFEST if p.endswith('/migration.sql')])==EXPECTED_MIGRATION_COUNT,'Manifest missing entries')
    migrations(P(__file__).resolve().parents[1])
    print('BOOTSTRAP_SELF_TEST=PASS (URL and name guards, migration manifest; no database access)')

if __name__=='__main__':
    os.umask(0o077);p=argparse.ArgumentParser();m=p.add_mutually_exclusive_group(required=True);m.add_argument('--self-test',action='store_true');m.add_argument('--new-database');p.add_argument('--psql',default=shutil.which('psql'));p.add_argument('--expected-system-id');a=p.parse_args()
    try:
        if a.self_test:selftest()
        else:
            need(a.psql,'Provide --psql');bootstrap(P(__file__).resolve().parents[1],a.new_database,os.environ.get('ZOE_FRESH_POSTGRES_ADMIN_URL',''),a.psql,a.expected_system_id)
    except Exception as e:
        # Do not print subprocess arguments or raw URL parsing errors.
        print('BOOTSTRAP_REFUSED_OR_FAILED='+ (str(e) if type(e) is RuntimeError else type(e).__name__),file=sys.stderr);sys.exit(1)
