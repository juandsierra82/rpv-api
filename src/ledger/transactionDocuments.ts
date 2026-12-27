import type { Prisma, Transaction } from '../generated/prisma/client.ts'
import type { FileStorage } from '../fileStore.ts'
import { badUserInput } from '../graphql/errors.ts'
import type { TransactionInput } from '../graphql/generated/resolvers-types.ts'
import { checkUploadedFile } from '../graphql/resolvers/documents.ts'
import { requiredText } from '../graphql/inputChecks.ts'

const FOLDER = 'invoices'
const MAX_DOCUMENTS = 100
const BILL_NEEDS_DOCUMENT = "A project's bill needs at least one document, e.g. the invoice."

type Kind = Pick<TransactionInput, 'kind' | 'transacteeType'>
const isBill = ({ kind, transacteeType }: Kind) => kind === 'CHARGE' && transacteeType === 'PROJECT'

/** Project bills need a document; every file must be uploaded. Checked before the ledger is locked. */
export async function checkTransactionDocuments(
  inputs: TransactionInput[],
  fileStorage: FileStorage | null,
): Promise<void> {
  for (const input of inputs) {
    const { id, documents } = input
    if (id && documents?.length) {
      throw badUserInput('documents are for new transactions. Add others with createDocument.')
    }
    if (!id && isBill(input) && !documents?.length) throw badUserInput(BILL_NEEDS_DOCUMENT)
  }
  const documents = inputs.flatMap((input) => input.documents ?? [])
  if (documents.length > MAX_DOCUMENTS) {
    throw badUserInput(`Add at most ${String(MAX_DOCUMENTS)} documents at a time.`)
  }
  await Promise.all(documents.map(({ filePath }) => checkUploadedFile(filePath, fileStorage)))
}

/** A saved transaction can only become a project's bill if it already has a document. */
export async function assertNewBillsHaveDocuments(
  tx: Prisma.TransactionClient,
  inputs: TransactionInput[],
  current: Transaction[],
): Promise<void> {
  const ids = inputs.flatMap((input) => {
    const before = current.find(({ id }) => id === input.id)
    return before && isBill(input) && !isBill(before) ? [before.id] : []
  })
  if (ids.length === 0) return
  const documents = await tx.document.findMany({
    where: { resourceType: 'TRANSACTION', resourceId: { in: ids }, deletedAt: null },
    select: { resourceId: true },
  })
  if (ids.some((id) => !documents.some(({ resourceId }) => resourceId === id))) {
    throw badUserInput(BILL_NEEDS_DOCUMENT)
  }
}

/** Saves the documents of new transactions. `ids` are the transactions', in the order of the input. */
export async function createTransactionDocuments(
  tx: Prisma.TransactionClient,
  inputs: TransactionInput[],
  ids: string[],
): Promise<void> {
  const data = inputs.flatMap(({ documents }, index) =>
    (documents ?? []).map(({ title, filePath }, sortOrder) => ({
      namespacePrefix: FOLDER,
      kind: 'FILE' as const,
      type: 'INVOICE' as const,
      title: requiredText(title, 'title'),
      url: filePath,
      sortOrder,
      resourceType: 'TRANSACTION' as const,
      resourceId: ids[index],
    })),
  )
  if (data.length > 0) await tx.document.createMany({ data })
}
