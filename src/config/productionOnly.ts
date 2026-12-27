/** The live site's own AWS resources: real people's sign-in accounts and files. */
export const PRODUCTION = {
  COGNITO_USER_POOL_ID: 'us-east-1_TYl72zQgn',
  S3_BUCKET: 'royalpalmvillas-org',
}
const LOCAL_INSTEAD = {
  COGNITO_USER_POOL_ID: 'the rpv-users-dev user pool',
  S3_BUCKET: 'royalpalmvillas-org-dev',
}

type Setting = keyof typeof PRODUCTION

/** Only production may use production's resources, and production may use no others. */
export function checkProductionOnly(
  settings: Record<Setting, string | undefined>,
  isProduction: boolean,
): void {
  for (const name of Object.keys(PRODUCTION) as Setting[]) {
    const value = settings[name]
    if (!value || (value === PRODUCTION[name]) === isProduction) continue
    throw new Error(
      isProduction
        ? `${name} is not production's.`
        : `${name} is production's (real people's data). Locally, use ${LOCAL_INSTEAD[name]}; see .env.example.`,
    )
  }
}
