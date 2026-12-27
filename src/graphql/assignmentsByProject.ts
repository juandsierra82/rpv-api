import type { Prisma, PrismaClient, Vendor, VendorAssignment } from '../generated/prisma/client.ts'
import { createBatchLoader } from './batchLoader.ts'
import { today } from './resolvers/committees.ts'

export type AssignmentWithVendor = VendorAssignment & { vendor: Vendor }
export type AssignmentsByProject = (projectId: string) => Promise<AssignmentWithVendor[]>

/** Newest first; without a start date last. */
export const assignmentOrder = [
  { startDate: { sort: 'desc', nulls: 'last' } },
  { createdAt: 'desc' },
] as const satisfies Prisma.VendorAssignmentOrderByWithRelationInput[]

/** Current: not ended, whether or not it has started. */
export const isCurrent = (assignment: VendorAssignment): boolean =>
  assignment.endDate === null || assignment.endDate >= today()

export const currentOnly = <T extends VendorAssignment>(
  assignments: T[],
  current: boolean | null | undefined,
): T[] => (current ? assignments.filter(isCurrent) : assignments)

export const assignedToWorkflow = <T extends VendorAssignment>(assignments: T[], id: string) =>
  assignments.filter((assignment) => assignment.workflowId === id)

export const assignedToStep = <T extends VendorAssignment>(assignments: T[], id: string) =>
  assignments.filter((assignment) => assignment.stepId === id)

/** Per-request loader for the vendorAssignments of projects, workflows and steps, with the vendors. */
export const createAssignmentsByProject = (prisma: PrismaClient): AssignmentsByProject =>
  createBatchLoader(
    (projectIds) =>
      prisma.vendorAssignment.findMany({
        where: { projectId: { in: projectIds } },
        include: { vendor: true },
        orderBy: [...assignmentOrder],
      }),
    (assignment) => assignment.projectId,
  )
