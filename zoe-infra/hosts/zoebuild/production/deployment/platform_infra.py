"""Combined activation adapter for the existing authenticated Infra transaction.

Internal only: the enclosing transaction owns deployment.lock, peer enrollment,
reviewed routine plan, Web fence and the durable journal. Never create a second
Runner controller or resubmit an uncertain remote mutation.
"""
import time

import application_update_activation as routine
from coordinated_journal import digest
from deploy import require as need

PHASES = ('fence', 'replace', 'open')
ACTIVE = ('submitted', 'running')


def event(phase, suffix):
    return 'platform-infra-' + phase + '-' + suffix


def verify_binding(plan, manifest, scope):
    need(plan['peer_manifest'] == digest(manifest) and
         plan['peer_scope'] == digest(scope), 'PLATFORM_INFRA_PEER_DRIFT')


def observe(directory, manifest, scope):
    result = routine.routine_rpc(directory, manifest, scope)
    need(result['scope'] == scope and type(result['active']) is bool and
         type(result['phase_ready']) is bool, 'PLATFORM_INFRA_RESPONSE')
    return result


def proved(result, status):
    # The existing peer deliberately returns phase_ready=False once open;
    # its authenticated opened proof validates the live Runner and gate.
    return (result['status'] == status and result['active'] is False and
            result['phase_ready'] is (status != 'opened'))


def phase(directory, manifest, scope, plan, name, *, assert_guard, record,
          events, clock=time.monotonic, sleep=time.sleep):
    """Submit once, observe exact authenticated completion, fail closed on ambiguity.

    assert_guard must check the real live Web/renewal/workload prerequisites
    appropriate to this phase. It is invoked before and after remote operations.
    record must durably append the event to events before returning. No CLI.
    """
    verify_binding(plan, manifest, scope)
    need(name in PHASES, 'PLATFORM_INFRA_PHASE')
    expected = [event(p, suffix) for p in PHASES for suffix in ('intent','verified')]
    history = [e for e in events if e.startswith('platform-infra-')]
    need(history == expected[:len(history)], 'PLATFORM_INFRA_HISTORY')
    intent, done = event(name,'intent'), event(name,'verified')
    index = 2 * PHASES.index(name)
    need(index <= len(history) <= index+2, 'PLATFORM_INFRA_PHASE_ORDER')
    prior, target = routine.ROUTINE_PHASES[name]
    def sample():
        assert_guard()
        result = observe(directory, manifest, scope)
        assert_guard()
        return result
    live = sample()
    if done in history:
        need(proved(live,target), 'PLATFORM_INFRA_COMPLETION_DRIFT')
        return
    if intent not in history:
        need(proved(live,prior), 'PLATFORM_INFRA_BASELINE')
        record(intent, {'scope':digest(scope), 'phase':name})
        need(intent in events, 'PLATFORM_INFRA_JOURNAL_NOT_UPDATED')
        need(proved(sample(),prior), 'PLATFORM_INFRA_SUBMIT_DRIFT')
        # The peer has its own durable phase journal and scoped systemd unit.
        # On transport failure inspect status; never resend the operation.
        try:
            routine.routine_rpc(directory,manifest,scope,'routine-submit',name)
        except Exception:
            pass
        live = sample()
    deadline = clock() + (1800 if name == 'replace' else 900)
    while not proved(live,target):
        need(live['status'] in ACTIVE and live['active'] is True,
             'PLATFORM_INFRA_UNCERTAIN_OR_BLOCKED:'+name)
        need(clock() < deadline, 'PLATFORM_INFRA_TIMEOUT:'+name)
        sleep(3)
        live = sample()
    record(done, {'scope':digest(scope), 'status':target})
    need(done in events, 'PLATFORM_INFRA_JOURNAL_NOT_UPDATED')
    need(proved(sample(),target), 'PLATFORM_INFRA_COMPLETION_DRIFT')
