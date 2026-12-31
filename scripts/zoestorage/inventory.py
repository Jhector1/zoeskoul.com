"""Index actual storage references from the immutable integration tree."""
import subprocess, re, sys
revision='a51a11155aa015449f1ac570275622f698d21d52'
if len(sys.argv)>1:
 revision=subprocess.check_output(['git','rev-parse','--verify',sys.argv[1]+'^{commit}'],text=True).strip()
terms={
 'transport':r'zoestorage|storage-client|storage-core|cloudflarestorage|r2[.]json|cloudflareR2|privateR2|R2_BUCKET|AWS4-HMAC|S3Client|presign|readRange|ObjectStore',
 'objects':r'objectKey|objectSha256|mediaAsset|mediaVariant|privateObject|thumbnail|projectMedia|managedBinary|projectFileFolder|fileOrganization|mimeObject|fileObject',
 'delivery':r'payloadStorage|deliveryArtifact|sentArchive|cl[a]md|quarantine|attachment|mailPublication|storageUsed',
 'retention':r'multipart|originalPurge|trashRoot|trashedAt|reclamation|variantPin|storageBytes|nativeStorage|resourceCapacity|platformResource|storageMeasurement|retainedPayload',
 'runtime':r'workspaceStorage|previewStorage|previewRegistry|previewWorkspace|previewOperationJournal|writeFile\(|mkdtemp|cacheDir|workspaceRoot',
 'records':r'BuildArtifact|published-artifacts|hostedPublication|TutoringSessionDocument|PaymentArchive|mediaGenerationJob|ZoeAiPrivateImage|mediaDispatch|mediaClient',
}
print('classification\tpath\tmatched capabilities')
for line in subprocess.check_output(['git','grep','-ilE','|'.join(terms.values()),revision,'--','apps','packages','zoe-infra','infra','scripts','tools','tests']).decode().splitlines():
 path=line.split(':',1)[1]
 if not re.search(r'\.(?:[cm]?[jt]sx?|sql|prisma|py|sh|ya?ml|toml|example|go)$|Dockerfile$',path):continue
 body=subprocess.check_output(['git','show',line]).decode(errors='replace')
 tags=[k for k,v in terms.items() if re.search(v,body,re.I)]
 category='3 product'
 if re.search(r'test\.|/tests?/|fixture|spec\.|/scripts/|^scripts/|^tools/|^zoe-infra|^infra/',path):category='6 test/operator'
 elif '/migrations/' in path:category='5 historical SQL'
 elif re.search(r'build-application/src/(projectMedia|cloudflare|prismaBuildMedia)|billing/(resourceCapacityPolicy|nativeStorageReconciliation|platformResourceLedger)|build-contracts/src/media|/(verifyCompletedOriginalPurge|durableOriginalMultipart|verifyOriginalMultipartObject|cancelOriginalMultipart|projectFileOrganizationContract|prismaOriginalMultipartJournal)\.',path):category='1 reusable'
 elif re.search(r'\x60(project-media(-variants)?|published-artifacts)/\$',body):category='2 consolidate keys'
 elif path.startswith('apps/runner/') or tags==['runtime']:category='4 runtime'
 elif 'hostedPublication' in path:category='7 hosting boundary'
 print(category,path,','.join(tags),sep='\t')
