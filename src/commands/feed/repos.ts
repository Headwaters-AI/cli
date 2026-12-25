import {BaseCommand} from '../../base.js'
import {githubProblem, repositories} from '../../feeds/github.js'

export default class FeedRepos extends BaseCommand {
  static description = 'The GitHub repositories your GitHub CLI sign-in (gh) can see, the latest pushed first, at most 100. Any of them, or any public one, can be a feed: hwai feed:connect github:<owner>/<repo>. Free.'

  static flags = {...BaseCommand.baseFlags}

  async run(): Promise<unknown> {
    await this.parse(FeedRepos)
    const problem = githubProblem()
    if (problem) this.error(problem)
    let repos
    try {
      repos = await repositories()
    } catch (err) {
      this.error((err as Error).message)
    }
    if (!this.jsonEnabled()) for (const r of repos) this.log(`${r.repo}${r.private ? ' (private)' : ''}`)
    return {repos}
  }
}
