import type { CodegenConfig } from '@graphql-codegen/cli'

// Generates TypeScript types for the resolvers from src/graphql/schema.graphql.
// Run `yarn codegen` after changing the GraphQL schema.
const config: CodegenConfig = {
  schema: 'src/graphql/schema.graphql',
  generates: {
    'src/graphql/generated/resolvers-types.ts': {
      plugins: ['typescript', 'typescript-resolvers'],
      config: {
        // Node runs .ts directly, so output only erasable TypeScript: type-only imports, no enums.
        useTypeImports: true,
        enumsAsTypes: true,
        contextType: '../context.ts#GraphQLContext',
        // Resolvers return Prisma rows; relation fields are resolved per type.
        mappers: {
          User: '../../generated/prisma/client.ts#User as UserModel',
          Person: '../../generated/prisma/client.ts#Person as PersonModel',
          Unit: '../models.ts#UnitParent',
          Building: '../../generated/prisma/client.ts#Building as BuildingModel',
          Committee: '../../generated/prisma/client.ts#Committee as CommitteeModel',
          UnitOwner: '../../generated/prisma/client.ts#UnitOwner as UnitOwnerModel',
          UnitResident: '../../generated/prisma/client.ts#UnitResident as UnitResidentModel',
          UnitTransaction:
            '../../generated/prisma/client.ts#UnitTransaction as UnitTransactionModel',
          Announcement: '../../generated/prisma/client.ts#Announcement as AnnouncementModel',
          Document: '../../generated/prisma/client.ts#Document as DocumentModel',
          Role: '../../generated/prisma/client.ts#Role as RoleModel',
          SignInLink: '../../generated/prisma/client.ts#SignInLink as SignInLinkModel',
          CurrentUser: '../../auth/authService.ts#AuthUser',
          CommitteeMember: '../models.ts#CommitteeMemberParent',
          BoardMember: '../models.ts#CommitteeMemberParent',
          DocumentSection:
            '../../generated/prisma/client.ts#DocumentSection as DocumentSectionModel',
        },
        scalars: {
          Date: { input: 'Date', output: 'Date | string' },
          DateTime: { input: 'Date', output: 'Date | string' },
        },
      },
    },
  },
}

export default config
