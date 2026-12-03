import chalk from 'chalk'
import { differenceInDays, isValid, parseISO, startOfWeek, sub } from 'date-fns'
import { nb } from 'date-fns/locale'
import fs from 'node:fs'
import yargs, { Argv } from 'yargs'
import { hideBin } from 'yargs/helpers'

import { auth } from './actions/auth.ts'
import { checkBuilds } from './actions/builds/builds.ts'
import { coAuthors } from './actions/co-authors.ts'
import { completion } from './actions/completion.ts'
import { dockerImages } from './actions/docker.ts'
import { runDoctor } from './actions/doctor/doctor.ts'
import { openRepoWeb } from './actions/gh.ts'
import { pullAllRepositories } from './actions/git.ts'
import { gradlePdlClient, gradleRegula, gradleTsmInput } from './actions/gradle/gradle.ts'
import { convertKcatToKafkaCtl } from './actions/kafka/config-convert.ts'
import { cleanup, kafkaConfig } from './actions/kafka/kafka.ts'
import { ktor, ktorInfo } from './actions/ktor/ktor.ts'
import { lastCommits } from './actions/last-commits.ts'
import { open } from './actions/open.ts'
import { openPrs } from './actions/prs.ts'
import { getRepoMainBranch } from './actions/repo-metadata.ts'
import { queryForRelevantRepos } from './actions/repo-query.ts'
import { printDistrolessDigest, updateDistroless } from './actions/repos/distroless/distroless.ts'
import { distrolessBumpTypes } from './actions/repos/distroless/images.ts'
import { getRepos } from './actions/repos/repos.ts'
import { syncRepoSettings } from './actions/repos/settings/sync.ts'
import { addToIgnoreList, deleteFromIgnoreList, getIgnoreList } from './actions/search/ignore-list.ts'
import { IDNUMBER_REGEX, searchRepos } from './actions/search/search.ts'
import { syncCmd } from './actions/sync-cmd/sync-cmd.ts'
import { syncFileAcrossRepos } from './actions/sync-file.ts'
import {
    syncReplace,
    syncReplaceReset,
    syncReplaceStatus,
    syncReplaceCommit,
    syncReplaceReview,
    syncReplaceRediff,
    syncReplaceOpenVscode,
    syncReplaceRun,
    syncReplaceMenu,
    syncReplaceInteractive,
} from './actions/sync-replace/sync-replace.ts'
import { displayMembers } from './actions/team.ts'
import { getAllVulns } from './actions/vulns/vulns.ts'
import { openResource } from './actions/web.ts'
import { displayCommitsForPeriod } from './actions/work/work.ts'
import { updateAnalytics } from './analytics'
import { showUsageAnalytics } from './analytics/analytics-global.ts'
import { clearReposCache, setForceRefetch } from './common/cache/repos-cache.ts'
import { getConfig, updateConfig } from './common/config.ts'
import { log, logError } from './common/log.ts'
import { reportChangesSinceLast, updateToNewestVersion } from './updater/self-updater.ts'

export const getYargsParser = (argv: string[]): Argv =>
    yargs(hideBin(argv))
        .scriptName('tsm')
        .command({
            command: 'doctor',
            describe: 'check that all tooling and such looks OK',
            aliases: ['doc', 'check'],
            handler: runDoctor,
        })
        .alias('doctor', 'doc')
        .command('auth', 'login to gcloud', auth)
        .command(
            'commits',
            'get the last commits for every repo in the team',
            (yargs) =>
                yargs
                    .positional('order', {
                        type: 'string',
                        default: 'desc',
                        describe: 'the order the commits should be sorted in',
                        choices: ['asc', 'desc'],
                    })
                    .positional('limit', {
                        type: 'number',
                        default: undefined,
                        describe: 'the number of commits to return',
                    }),
            async (args) => lastCommits(args.order as 'asc' | 'desc', args.limit),
        )
        .command(
            'prs',
            'get all open pull requests',
            (yargs) =>
                yargs
                    .option('skip-bots', { type: 'boolean', alias: 'b', describe: "don't include bot pull requests" })
                    .positional('drafts', { type: 'boolean', default: false, describe: 'include draft pull requests' }),
            async (args) => openPrs(args.drafts, args.skipBots ?? false),
        )
        .command(
            'repos',
            'get all repos',
            (yargs) =>
                yargs
                    .positional('query', {
                        type: 'string',
                        demandOption: false,
                        describe:
                            'execute this bash command in all repos and return all repos that give the error code 0',
                    })
                    .option('sync-settings', {
                        type: 'boolean',
                        conflicts: ['query', 'update-distroless'],
                        describe:
                            'sync all repository settings across this teams repositories, e.g. merge settings etc.',
                    })
                    .option('update-distroless', {
                        type: 'string',
                        conflicts: ['query', 'sync-settings'],
                        describe:
                            'sync all repository settings across this teams repositories, e.g. merge settings etc.',
                    })
                    .option('force', {
                        type: 'boolean',
                        default: false,
                        describe: 'ignore the 3 hour repo cache and fetch a fresh list of repos from github',
                    }),
            async (args) => {
                if (args.force) {
                    clearReposCache()
                    setForceRefetch(true)
                }

                if (args.syncSettings) {
                    return syncRepoSettings()
                }

                if (args.updateDistroless != null) {
                    return updateDistroless(args.updateDistroless)
                }

                return args.query ? queryForRelevantRepos(args.query) : getRepos()
            },
        )
        .command(
            'distroless',
            'update distroless digests across repos, or print the latest digest',
            (yargs) =>
                yargs
                    .option('update', {
                        type: 'string',
                        choices: distrolessBumpTypes,
                        conflicts: 'digest',
                        describe: 'update all repos using this distroless image to the newest digest',
                    })
                    .option('digest', {
                        type: 'string',
                        choices: distrolessBumpTypes,
                        conflicts: 'update',
                        describe: 'print the newest digest for this distroless image',
                    })
                    .check((args) => {
                        if (args.update == null && args.digest == null) {
                            throw new Error('Provide either --update=<type> or --digest=<type>')
                        }
                        return true
                    }),
            async (args) => {
                if (args.digest != null) {
                    return printDistrolessDigest(args.digest)
                }
                if (args.update != null) {
                    return updateDistroless(args.update)
                }
            },
        )
        .command(
            'vulns',
            'get all vulnerabilities for the team (Github)',
            (yargs) => yargs.option('levels', { type: 'array', default: ['LOW', 'MODERATE', 'HIGH', 'CRITICAL'] }),
            async (args) => {
                if (args.levels.some((it) => !['LOW', 'MODERATE', 'HIGH', 'CRITICAL'].includes(it as string))) {
                    logError(
                        `\nOne or more levels are not valid, use one of: \n\tLOW, MODERATE, HIGH, CRITICAL, was: ${args.levels.join(', ')}`,
                    )
                    process.exit(1)
                }
                return getAllVulns(args.levels as string[])
            },
        )
        .command(
            'builds',
            'checks all repos for failing builds (on main)',
            (yargs) =>
                yargs.option('rerun-failed', {
                    type: 'boolean',
                    demandOption: false,
                    default: false,
                }),
            async (args) => {
                await checkBuilds(args.rerunFailed)
            },
        )
        .command(
            'git',
            'keep our repos in sync, ex: tsm git sync',
            (yargs) =>
                yargs.command('sync', 'Clone and/or update all repos (with no unstaged changes)', async () => {
                    const config = await getConfig()
                    if (config.gitDir == null) {
                        log(`${chalk.red('Git dir not set, run: ')}${chalk.yellow('tsm config --git-dir=<dir>')}`)
                        process.exit(1)
                    }

                    await pullAllRepositories(config.gitDir)
                }),
            () => {
                log('Use one of the following commands:')
                log('\ttsm git sync')
            },
        )
        .command(
            'work',
            'see what has happened the last week (or more)',
            (yargs) =>
                yargs
                    .positional('fom', { type: 'string' })
                    .positional('days', { type: 'string', implies: 'fom' })
                    .positional('author', { type: 'string' })
                    .option('unknown', {
                        type: 'boolean',
                        describe: 'include uncategorized commits',
                    })
                    .option('this-week', {
                        type: 'boolean',
                        alias: 't',
                        describe: 'from the start of this week until today',
                        conflicts: ['fom', 'days'],
                    }),
            (args) => {
                if (args.fom && !isValid(parseISO(args.fom))) {
                    log(`The value ${chalk.red(args.fom)} is not a valid date`)
                    return
                }

                if (args.thisWeek) {
                    const fom = startOfWeek(new Date(), { locale: nb })
                    const days = differenceInDays(new Date(), fom)

                    return displayCommitsForPeriod(fom, days, args.unknown ?? false, args.author ?? null)
                } else {
                    const fom = args.fom ? parseISO(args.fom) : sub(new Date(), { days: 7 })
                    const days = args.days ? parseInt(args.days) : 7

                    return displayCommitsForPeriod(fom, days, args.unknown ?? false, args.author ?? null)
                }
            },
        )
        .command(
            'team',
            'get all team members',
            (yargs) =>
                yargs.positional('name', {
                    type: 'string',
                    description: 'override team to look up, ex: tsm team --name=flex',
                }),
            async (yargs) => displayMembers(yargs.name ?? null),
        )
        .command(
            'sync-file',
            'sync a file across specified repos',
            (yargs) =>
                yargs.positional('query', {
                    type: 'string',
                    demandOption: true,
                    describe: 'execute this bash command in all repos and return all repos that give the error code 0',
                }),
            async (args) => syncFileAcrossRepos(args.query),
        )
        .command(
            'sync-cmd',
            'execute a command across multiple repos and stage and commit the changes',
            (yargs) =>
                yargs
                    .positional('query', {
                        type: 'string',
                        demandOption: true,
                        describe:
                            'initial filter cmd to select relevant repos to execute cmd in, e.g. --query="cat package.json" for all node repos',
                    })
                    .positional('cmd', {
                        type: 'string',
                        demandOption: true,
                        describe: 'execute this command in all repos',
                    })
                    .option('force', {
                        type: 'boolean',
                        alias: 'f',
                        describe: 'auto accept all changes',
                    }),
            async (args) => syncCmd(args.query, args.cmd, args.force ?? false),
        )
        .command(
            'sync-replace',
            'search and replace or delete text blocks across all repos',
            (yargs) =>
                yargs
                    .command('reset', 'clear all tracked files', async () => syncReplaceReset())
                    .command('status', 'show currently tracked files', async () => syncReplaceStatus())
                    .command('review', 'review each tracked file and keep or undo', async () => syncReplaceReview())
                    .command('rediff', 'find and add new changes from tracked repos', async () => syncReplaceRediff())
                    .command('vscode', 'open all tracked repos in VS Code', async () => syncReplaceOpenVscode())
                    .command(
                        'run [cmd]',
                        'run a command in all tracked repos',
                        (yargs) =>
                            yargs.positional('cmd', {
                                type: 'string',
                                describe: 'command to run in each tracked repo',
                            }),
                        async (args) => syncReplaceRun(args.cmd),
                    )
                    .command('commit', 'commit all tracked files', async () => syncReplaceCommit())
                    .option('start', {
                        type: 'string',
                        alias: 's',
                        describe: 'start pattern to match',
                    })
                    .option('end', {
                        type: 'string',
                        alias: 'e',
                        describe: 'end pattern for multi-line match (if omitted, matches single line only)',
                    })
                    .option('replace', {
                        type: 'string',
                        alias: 'r',
                        describe: 'replacement text (if omitted, matched lines are deleted)',
                    })
                    .option('file-pattern', {
                        type: 'string',
                        alias: 'g',
                        default: '**/*',
                        describe: 'file pattern to search in (default: **/*)',
                    })
                    .option('repo-type', {
                        type: 'string',
                        alias: 't',
                        default: 'all',
                        choices: ['all', 'jvm', 'node'],
                        describe: 'filter repos by type: all, jvm (Gradle/Kotlin/Java), or node',
                    })
                    .option('force', {
                        type: 'boolean',
                        alias: 'f',
                        describe: 'auto accept all changes',
                    })
                    .option('exclude-start', {
                        type: 'boolean',
                        alias: 'xs',
                        describe: 'keep the line matching start pattern (only replace content after it)',
                    })
                    .option('exclude-end', {
                        type: 'boolean',
                        alias: 'xe',
                        describe: 'keep the line matching end pattern (only replace content before it)',
                    })
                    .option('inline', {
                        type: 'boolean',
                        alias: 'i',
                        describe: 'replace only the matched string, not the entire line',
                    }),
            async (args) => {
                if (args.start) {
                    return syncReplace(
                        args.start,
                        args.end,
                        args.replace,
                        args.force ?? false,
                        args.filePattern,
                        args.repoType as 'all' | 'jvm' | 'node',
                        args.excludeStart ?? false,
                        args.excludeEnd ?? false,
                        args.inline ?? false,
                    )
                }
                const choice = await syncReplaceMenu()
                switch (choice) {
                    case 'status':
                        return syncReplaceStatus()
                    case 'new':
                        return syncReplaceInteractive()
                    case 'review':
                        return syncReplaceReview()
                    case 'rediff':
                        return syncReplaceRediff()
                    case 'vscode':
                        return syncReplaceOpenVscode()
                    case 'run':
                        return syncReplaceRun()
                    case 'reset':
                        return syncReplaceReset()
                    case 'commit':
                        return syncReplaceCommit()
                }
            },
        )
        .command(
            'primary-branch',
            'get misc repo metadata',
            (yargs) =>
                yargs.positional('show-main', {
                    type: 'boolean',
                    default: false,
                    describe: 'include main branches in output',
                }),
            async (args) => getRepoMainBranch(args.showMain),
        )
        .command(
            'mob',
            'make a mob commit',
            (yargs) =>
                yargs
                    .positional('message', {
                        type: 'string',
                        alias: 'm',
                        describe: 'commit message with co-authors',
                        conflicts: 'amend',
                    })
                    .option('amend', {
                        type: 'boolean',
                        describe: 'amend the commit with co-authors',
                        conflicts: 'message',
                    }),
            async (args) => coAuthors(args.message, args.amend),
        )
        .command(
            'config',
            'set config for tsm',
            (yargs) =>
                yargs
                    .positional('git-dir', {
                        type: 'string',
                        describe: 'set the git dir to use for tsm git commands',
                    })
                    .positional('team', {
                        type: 'string',
                        describe: 'set the team to use for tsm commands',
                    }),
            async (args) => {
                if (args.gitDir == null && args.team == null) {
                    const config = await getConfig()

                    log(chalk.green('Current config:'))
                    Object.entries(config).forEach(([key, value]) => {
                        log(`${key}: ${chalk.yellow(value)}`)
                    })
                    return
                }

                if (args.team) {
                    await updateConfig({
                        team: args.team,
                    })
                    log(`Team set to: ${chalk.green(args.team)}`)
                    return
                }

                if (args.gitDir) {
                    if (!(fs.existsSync(args.gitDir) && fs.statSync(args.gitDir).isDirectory())) {
                        log(`${chalk.red('Git dir does not exist: ')}${chalk.yellow(args.gitDir)}`)
                        log(`Please provide a full path to an existing directory. :)`)
                        if (args.gitDir.includes('~')) {
                            log('Hint: ~ is not expanded in node, use $HOME instead')
                        }
                        process.exit(1)
                    }
                    await updateConfig({
                        gitDir: args.gitDir,
                    })
                    return
                }
            },
        )
        .command(
            'upgrade',
            'update the cli',
            (yargs) => yargs,
            async () => updateToNewestVersion(),
        )
        .command('changelog', 'get the latest changes in tsm cli', async () => {
            await reportChangesSinceLast(null)
        })
        .command(
            'analytics',
            'get your own usage stats for tsm cli',
            (yargs) =>
                yargs.option('detailed', {
                    type: 'boolean',
                    demandOption: false,
                    alias: 'd',
                }),
            async (args) => {
                await showUsageAnalytics(args.detailed ?? false)
            },
        )
        .command(
            'open [project]',
            'open command that opens a project in IntelliJ IDEA',
            (yargs) =>
                yargs.positional('project', {
                    type: 'string',
                    description: 'project to open',
                    default: null,
                }),
            async (args) => {
                await open(args.project ?? null)
            },
        )
        .command(
            'web [what]',
            'open web page',
            (yargs) =>
                yargs
                    .positional('what', {
                        type: 'string',
                        description: 'what to open, e.g. "docs"',
                        default: null,
                    })
                    .positional('env', {
                        type: 'string',
                        description: 'if app is provided, what env, e.g. "dev"',
                        default: null,
                    }),
            async (args) => {
                if (args.env != null && !['dev', 'demo', 'prod'].includes(args.env)) {
                    logError(`\n${args.env} is not a valid env, use one of: dev, demo, prod\n`)
                    process.exit(1)
                }

                await openResource(args.what ?? null, args.env ?? null)
            },
        )
        .command(
            'gh [repo]',
            'open github repo in browser',
            (yargs) =>
                yargs
                    .positional('repo', {
                        type: 'string',
                        description: 'what to open, e.g. "sykmeldinger", can be partial',
                        default: null,
                    })
                    .option('skip-cache', {
                        type: 'boolean',
                        description: 'force fetching of repos from github',
                        default: undefined,
                    }),
            async (args) => openRepoWeb(args.repo ?? null, args.skipCache || undefined),
        )
        .command(
            'search',
            'search github repos for a given regex',
            (yargs) =>
                yargs
                    .option('team', {
                        type: 'string',
                        description: 'team to search in, defaults to current team',
                        default: null,
                    })
                    .option('repo', {
                        type: 'string',
                        description:
                            "repo to search in, defaults to all repos, if team not set this must be on the format 'owner/reponame'",
                        default: null,
                    })
                    .option('search', {
                        type: 'string',
                        description: 'regex to search for, defaults to regex for id-numbers',
                        default: IDNUMBER_REGEX.source,
                    })
                    .option('archived', {
                        type: 'boolean',
                        description: 'include archived repos in search',
                        default: true,
                    })
                    .command('ignore', 'manage ignore list for each search term', (yargs) =>
                        yargs
                            .command(
                                'add [value]',
                                'Add to ignore list',
                                (yargs) =>
                                    yargs.positional('value', {
                                        type: 'string',
                                        description: 'value to add to ignore list',
                                    }),
                                async (args) => {
                                    if (args.value != null) {
                                        await addToIgnoreList(args.search, args.value)
                                    } else {
                                        logError(`Need to spesify a value to add`)
                                        process.exit(1)
                                    }
                                },
                            )
                            .command(
                                'remove [value]',
                                'Remove from ignore list',
                                (yargs) =>
                                    yargs.positional('value', {
                                        type: 'string',
                                        description: 'value to add to ignore list',
                                        default: null,
                                    }),
                                async (args) => {
                                    if (args.value != null) {
                                        await deleteFromIgnoreList(args.search, args.value)
                                    } else {
                                        logError(`Need to spesify a value to remove`)
                                        process.exit(1)
                                    }
                                },
                            )
                            .command(
                                'list [value]',
                                'list ignore list',
                                (yargs) =>
                                    yargs.positional('value', {
                                        type: 'string',
                                        description: 'search term, to list specific ignore values',
                                        required: false,
                                        default: null,
                                    }),
                                async (args) => {
                                    if (args.value != null) {
                                        log(chalk.green(`Ignore list for ${args.value}`))
                                        ;(await getIgnoreList(args.value)).forEach((item) => {
                                            log(chalk.yellow(`\t${item}`))
                                        })
                                    } else {
                                        const config = await getConfig()
                                        const keys = Object.keys(config.searchIgnoreLists)
                                        if (keys.length == 0) {
                                            log(chalk.yellow('No ignore lists'))
                                        } else {
                                            keys.forEach((key) => {
                                                log(
                                                    chalk.yellowBright(
                                                        `SearchTerm: ${chalk.bgMagenta(key)}, file: ${config.searchIgnoreLists[key]}`,
                                                    ),
                                                )
                                            })
                                        }
                                    }
                                },
                            ),
                    ),
            async (argv) => {
                // This handler runs for 'search' *without* the 'ignore' subcommand
                await searchRepos(argv.team || undefined, argv.repo || undefined, argv.search, argv.archived)
            },
        )
        .command(
            'kafka',
            'kafka cli for kafka stuff',
            (yargs) =>
                yargs
                    .command(
                        'config [app]',
                        'get config for kafka for app',
                        (yargs) =>
                            yargs.positional('app', {
                                type: 'string',
                                default: null,
                                describe: 'app name',
                            }),
                        async (args) => {
                            await kafkaConfig(args.app)
                        },
                    )
                    .command(
                        'clean',
                        'clean up kafka config',
                        (yargs) => yargs,
                        async () => {
                            await cleanup()
                        },
                    )
                    .command(
                        'convert [kcat-file]',
                        'convert kcat output form nais kafka command',
                        (yargs) =>
                            yargs.positional('kcat-file', {
                                type: 'string',
                                describe: 'full path to the output kcat file from nais kafka credentials',
                            }),
                        async ({ kcatFile }) => {
                            if (!kcatFile) {
                                logError(
                                    `\nPlease provide the path to the kcat file, e.g. tsm kafka convert /path/to/kcat.config\n`,
                                )
                                process.exit(1)
                            }
                            await convertKcatToKafkaCtl(kcatFile)
                        },
                    ),
            () => {
                log('Use one of the following commands:')
                log('\ttsm kafka config "app-name"')
            },
        )
        .command(
            'ktor',
            'find repos with no.nav.tsm:ktor in settings.gradle.kts',
            (yargs) =>
                yargs
                    .option('update', {
                        type: 'boolean',
                        default: false,
                        describe: 'upgrade repos to the latest tsm-ktor release, build them and offer to push',
                    })
                    .command(
                        'info',
                        'list which tsm-ktor library modules each app uses (tsmKtorLibs.* in build.gradle.kts)',
                        (yargs) => yargs,
                        async () => {
                            await ktorInfo()
                        },
                    ),
            async (args) => {
                if (args._[1] != null) return

                await ktor(args.update)
            },
        )
        .command(
            'gradle',
            'gradle stuff',
            (yargs) =>
                yargs
                    .command(
                        'tsm-input',
                        'find repos using no.nav.tsm.sykmelding:input and which version they use',
                        (yargs) =>
                            yargs.option('update', {
                                type: 'boolean',
                                default: false,
                                describe:
                                    'upgrade correctly configured repos to the latest tsm-sykmelding-input release, build them and offer to push',
                            }),
                        async (args) => {
                            await gradleTsmInput(args.update)
                        },
                    )
                    .command(
                        'regula',
                        'find repos using the regulus-regula libs and which versions they use',
                        (yargs) =>
                            yargs.option('update', {
                                type: 'boolean',
                                default: false,
                                describe:
                                    'upgrade correctly configured repos to the latest regulus-regula release, build them and offer to push',
                            }),
                        async (args) => {
                            await gradleRegula(args.update)
                        },
                    )
                    .command(
                        'pdl-client',
                        'find repos using no.nav.tsm:pdl-client and which version they use',
                        (yargs) =>
                            yargs.option('update', {
                                type: 'boolean',
                                default: false,
                                describe:
                                    'upgrade correctly configured repos to the latest tsm-pdl-client release, build them and offer to push',
                            }),
                        async (args) => {
                            await gradlePdlClient(args.update)
                        },
                    ),
            () => {
                log('Use one of the following commands:')
                log('\ttsm gradle tsm-input')
                log('\ttsm gradle regula')
                log('\ttsm gradle pdl-client')
            },
        )
        .command(
            'docker',
            'docker stuff',
            (yargs) =>
                yargs.command('images', 'see all the different images we use and which repo', async () => {
                    await dockerImages()
                }),
            () => {
                log('Use one of the following commands: ')
                log('\ttsm docker images')
            },
        )
        // Enables `tsm --get-yargs-completions`, hidden since `tsm completion` is the user facing bit
        .completion('__completions', false)
        .command(
            'completion',
            'shell completions, use --install to set it up automatically',
            (yargs) =>
                yargs.option('install', {
                    type: 'boolean',
                    default: false,
                    describe: 'write the completion script to where your shell picks it up',
                }),
            async (args) => {
                await completion(args.install, getCompletionScript())
            },
        )
        .middleware(async (yargs) => {
            const { $0: _, _: command, ...args } = yargs

            if (command[0] === 'update') {
                // Ignore update command, since it's always being run
                return
            }

            if (process.argv.includes('--get-yargs-completions')) {
                // The shell asking for completions isn't usage worth tracking
                return
            }

            void updateAnalytics(command, args)
        })

/**
 * The completion script yargs generates for the shell in `$SHELL`. Yargs only knows how to print
 * it, so we catch it on its way to stdout.
 */
function getCompletionScript(): string {
    // oxlint-disable no-console -- yargs logs the script through console.log, so we have to catch it there
    const lines: string[] = []
    const original = console.log

    console.log = (...args: unknown[]): void => void lines.push(args.join(' '))

    try {
        getYargsParser(['bun', 'tsm']).showCompletionScript()
    } finally {
        console.log = original
    }

    return (
        lines
            .join('\n')
            // Yargs points at its own hidden completion command, ours is nicer
            .replace(/^# Installation:.*\n#\s+or.*$/m, '# Installation: tsm completion --install')
    )
}
