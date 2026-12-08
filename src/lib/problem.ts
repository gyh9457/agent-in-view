export class TaskProblem extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
