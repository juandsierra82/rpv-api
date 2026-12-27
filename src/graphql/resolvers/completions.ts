import type {
  Completion as CompletionModel,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.ts'
import { isDueDate, nextDueDate, toSchedule, type Schedule } from '../../projects/schedule.ts'
import { badUserInput, conflict, knownPrismaError } from '../errors.ts'
import type {
  CompletionResolvers,
  MutationResolvers,
  RepeatableType,
} from '../generated/resolvers-types.ts'
import type { GraphQLContext } from '../context.ts'
import { today } from './committees.ts'

/** Arguments for a record's `completions` relation. Prisma batches it across a list of records. */
export const completionList = {
  orderBy: { dueDate: 'desc' },
} as const satisfies Prisma.CompletionFindManyArgs

/** The `schedule`, `completions` and `nextDueDate` fields of projects, workflows and steps. */
export function scheduleFields(
  load: (prisma: PrismaClient, id: string) => Promise<CompletionModel[] | null>,
) {
  return {
    schedule: (record: Schedule) => toSchedule(record),
    completions: async ({ id }: { id: string }, _args: unknown, { prisma }: GraphQLContext) =>
      (await load(prisma, id)) ?? [],
    nextDueDate: async (
      record: Schedule & { id: string },
      _args: unknown,
      { prisma }: GraphQLContext,
    ) =>
      record.repeatStartDate
        ? nextDueDate(
            record,
            ((await load(prisma, record.id)) ?? []).map((completion) => completion.dueDate),
          )
        : null,
  }
}

const recordOf = (type: RepeatableType, id: string) =>
  ({ PROJECT: { projectId: id }, WORKFLOW: { workflowId: id }, STEP: { stepId: id } })[type]

function findSchedule(prisma: PrismaClient, type: RepeatableType, id: string) {
  const args = { where: { id }, include: { completions: true } }
  return {
    PROJECT: () => prisma.project.findUnique(args),
    WORKFLOW: () => prisma.workflow.findUnique(args),
    STEP: () => prisma.workflowStep.findUnique(args),
  }[type]()
}

export const completionMutations: MutationResolvers = {
  addCompletion: async (_parent, { input }, { prisma, currentUser }) => {
    const completedDate = input.completedDate ?? today()
    if (completedDate > today()) throw badUserInput('completedDate cannot be in the future.')
    const record = await findSchedule(prisma, input.type, input.id)
    if (!record) throw badUserInput(`There is no ${input.type.toLowerCase()} with this id.`)
    if (!record.repeatStartDate) throw badUserInput('It does not repeat. Give it a schedule first.')
    if (input.dueDate && !isDueDate(record, input.dueDate)) {
      throw badUserInput('dueDate is not one of its due dates.')
    }
    const dueDate =
      input.dueDate ??
      nextDueDate(
        record,
        record.completions.map((completion) => completion.dueDate),
      )
    if (!dueDate) throw badUserInput('It has no due dates left.')
    try {
      return await prisma.completion.create({
        data: {
          ...recordOf(input.type, input.id),
          dueDate,
          completedDate,
          markedById: currentUser?.id,
        },
      })
    } catch (error) {
      if (knownPrismaError(error)?.code === 'CONFLICT') {
        throw conflict('This due date is already marked done.')
      }
      throw error
    }
  },
  removeCompletion: (_parent, { id }, { prisma }) => prisma.completion.delete({ where: { id } }),
}

export const Completion: CompletionResolvers = {
  markedBy: ({ markedById }, _args, { prisma }) =>
    markedById ? prisma.user.findUnique({ where: { id: markedById } }) : null,
}
