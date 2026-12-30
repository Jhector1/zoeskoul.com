/** Public Mail application identity. Browser-safe; no runtime environment or server imports. */
export const mailApplication = {
  id:"zoemail", localOrigin:"http://mail.localhost:3006", stagingOrigin:"https://mail.zoeskoul.test", productionOrigin:"https://mail.zoeskoul.com",
} as const;
