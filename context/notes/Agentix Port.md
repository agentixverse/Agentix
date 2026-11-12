agentix/
  app/src/                      the screens; folders mirror tradespace's, so a change lands in matching places
    routes/                     one file per page: login, onboarding, dashboard, sector, orb, mission, studio,
                                threads, history, settings
    tradespace/                 sectors, orbs, policy editor, kill switch controls, connect panel
    strategy/                   studio, block editor with probe picker, tests, deployments
    missions/                   the mission sidebar: position, stops, exit rules, threads, rules, kills,
                                reconcile, timeline, manager
    threads/                    installed threads, trust, panel frames and their bridge
    activity/                   timeline, approvals, notifications
    portfolio/                  dashboard figures, export
    components/                 tables, charts, buttons. No money rules here
    api/                        client and live stream; imports tradespace's contract only

  host/src/                     the process: it builds the packages and wires them, nothing else
    main.ts                     start, recover in order, readiness, stop
    composition.ts              hands each package what it asks for
    api/
      server.ts                 routes, tokens, refusal → HTTP status
      tradespace.ts             accounts, sectors, orbs, threads, policy, kill switch
      strategy.ts               templates, tests, deployments
      execution.ts              missions, actions, close
      activity.ts               journal, approvals, live stream
      panels.ts                 serves thread panels
      mcp.ts                    the MCP gateway
    infrastructure/
      config.ts · database.ts (migration runner) · queue.ts · schedule.ts (bar close) · lock.ts
      token.ts · backup.ts · delivery.ts (email, push)

  packages/
    kernel/src/                 money · ids · hash · machine · clock · refusal · once · single-flight

    sandbox/
      bin/agx.ts                agx test and agx pack, for thread authors
      src/
        contract/               what a thread must answer: manifest · capabilities · market · statement · report
        registry/               releases (thread_registry): discover · store · scan · trust · conformance
        runtime/                a running thread: workerd · spawner · health · bindings · outbound
                                · read · act · storage
        blocks.ts               runs a block: context, probe, condition, auto exit, threshold, pairs, checklist
        secrets.ts · wallet.ts
        ports.ts                three questions the host answers: archived? network thread? what moved?
        migrations.ts

    harness/src/                agent (with its deadline) · model · memory · tools · evidence

    tradespace/src/
      index.ts                  makes one tradespace on one database: live, or a scratch one for a test
      contract.ts · migrations.ts
      accounts.ts · sectors.ts · orbs.ts · threads.ts · provisioning.ts
      policy.ts                 rules on a place
      kill-switch.ts            holds on a place
      workflows.ts              archive an orb, revoke trust
      strategy/                 templates · studio · deployments · reflex
      execution/                door · actions · missions
      portfolio/                positions · reconciliation · valuation
      agents/                   scout · managers · compliance · chat
      activity/                 journal · subscriptions · approvals · notifications

  threads/                      the threads we ship, each its own build: paper-net, paper-dex.
                                paper-dex is a thread author's starting point
  tests/                        across packages: rules.test.ts (the import rules), journeys/ (a user's
                                journeys end to end), fixtures/ (fault threads: hung, lying, slow)
  docs/  context/