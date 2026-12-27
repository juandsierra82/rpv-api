import type { SignInLinkService } from '../auth/signInLinks.ts'
import type { AuthService, AuthUser } from '../auth/authService.ts'
import type { CognitoAdmin } from '../auth/cognitoAdmin.ts'
import type { FileStorage } from '../fileStore.ts'
import type { PrismaClient } from '../generated/prisma/client.ts'
import type { RequestLog } from '../logging/requestLogger.ts'
import type { Access } from './access.ts'
import type { AssignmentsByProject } from './assignmentsByProject.ts'
import type { DocumentsByResource } from './documentsByResource.ts'
import type { NotesByRecord } from './notesByRecord.ts'
import type { TransactionsByTransactee } from './transactionsByTransactee.ts'

export interface GraphQLContext {
  prisma: PrismaClient
  currentUser: AuthUser | null
  authService: AuthService
  signInLinks: SignInLinkService
  /** What this request may read; see access.ts. */
  access: Access
  requestLog: RequestLog
  /** The API's public address, e.g. http://localhost:4000; turns stored file paths into full URLs. */
  apiUrl: string
  documentsByResource: DocumentsByResource
  assignmentsByProject: AssignmentsByProject
  transactionsByTransactee: TransactionsByTransactee
  notesByRecord: NotesByRecord
  /** Uploads straight to S3 and checks on stored files; null with FILES_STORAGE=local. */
  fileStorage: FileStorage | null
  /** Creates and removes Cognito sign-in accounts for invites; null with AUTH_PROVIDER=mock. */
  cognitoAdmin: CognitoAdmin | null
}
