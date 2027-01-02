#!/usr/bin/env python3
"""Offline IPv4-only egress plan for a centrally reviewed provider catalog.
Never creates a Docker network, changes a firewall, resolves DNS or connects to a provider.
"""
import argparse
import ipaddress
import json
from pathlib import Path
import re

NETWORK = 'zoemail-filtered-egress'
BRIDGE = 'br-zoemail-eg'
TABLE = 'zoemail_provider_egress'

def need(ok):
    if not ok:
        raise ValueError('provider egress plan refused')

def host(value):
    need(isinstance(value,str) and len(value)<=253 and value==value.lower())
    need(re.fullmatch(r'[a-z0-9-]+(?:\.[a-z0-9-]+)+',value) and re.search(r'\.[a-z]{2,63}$',value))
    need(all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',part) for part in value.split('.')))
    need(value.split('.')[-1] not in {'local','internal','localhost','test','invalid','example','onion','home','arpa'})
    return value

def address(value):
    need(isinstance(value,str))
    ip=ipaddress.IPv4Address(value)
    need(ip.is_global and not ip.is_multicast and not ip.is_reserved and not ip.is_loopback and not ip.is_link_local and not ip.is_unspecified)
    # Match the application-level extra IPv4 refusals.
    need(not any(ip in ipaddress.IPv4Network(n) for n in ('192.0.0.0/24','192.88.99.0/24','198.18.0.0/15')))
    return str(ip)

def addresses(values):
    need(isinstance(values,list) and 1<=len(values)<=32)
    result=sorted({address(x) for x in values})
    need(len(result)==len(values))
    return result

def unique(items):
    need(len(dict(items))==len(items))
    return dict(items)

def render(config):
    # Backwards-compatible single-provider review. Installed receipts remain valid.
    need(set(config)=={'provider','imap','smtp','port','imapIPv4','smtpIPv4','dnsIPv4','subnet','gateway'})
    need(config['provider']=='network-solutions' and ipaddress.IPv4Network(config['subnet']).prefixlen==28)
    return render_catalog({k:config[k] for k in ('dnsIPv4','subnet','gateway')} | {
        'profiles':[{k:config[k] for k in ('provider','imap','smtp','port','imapIPv4','smtpIPv4')}]})

def render_catalog(config):
    need(set(config)=={'profiles','dnsIPv4','subnet','gateway'})
    profiles=config['profiles']
    need(isinstance(profiles,list) and 1<=len(profiles)<=128)
    dns=addresses(config['dnsIPv4'])
    ips=set(); smtp_ports={}; catalog=[]; pairs=set()
    # Same exact approved provider pairs consumed by providerPolicy.ts. This
    # does not accept credentials, domains supplied by customers or OAuth URLs.
    for p in profiles:
        need(isinstance(p,dict) and set(p)=={'provider','imap','smtp','port','imapIPv4','smtpIPv4'})
        need(p['provider'] in ('network-solutions','generic') and type(p['port']) is int and p['port'] in (465,587))
        imap,smtp=host(p['imap']),host(p['smtp'])
        need(not any(re.search(r'(^|\.)(gmail|googlemail|google|outlook|office365|live|hotmail)\.com$',h) for h in (imap,smtp)))
        pair=(p['provider'],imap,smtp,p['port'])
        need(pair not in pairs); pairs.add(pair)
        ips.update(addresses(p['imapIPv4']))
        smtp_ports.setdefault(p['port'],set()).update(addresses(p['smtpIPv4']))
        catalog.append(dict(provider=p['provider'],imap=imap,smtp=smtp,port=p['port']))
    need(not set(dns)&(ips|set().union(*smtp_ports.values())))
    net=ipaddress.IPv4Network(config['subnet'],strict=True)
    need(24<=net.prefixlen<=28 and any(net.subnet_of(ipaddress.IPv4Network(n)) for n in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16')))
    gateway=ipaddress.IPv4Address(config['gateway'])
    need(gateway in net and gateway not in (net.network_address,net.broadcast_address))
    # This dedicated table cannot flush another firewall table. Drop rules run
    # before Docker's ordinary filter rules; accept is not a bypass of later chains.
    # All IPv6, host access, cross-bridge access and unsolicited inbound flows drop.
    def group(v): return '{ '+', '.join(sorted(v))+' }'
    smtp_rules='\n'.join(f'  iifname "{BRIDGE}" ip daddr {group(addrs)} tcp dport {port} ct state {{ new, established }} counter accept' for port,addrs in sorted(smtp_ports.items()))
    rules=f'''table inet {TABLE} {{
 chain provider_forward {{
  type filter hook forward priority -10; policy accept;
  iifname "{BRIDGE}" oifname "{BRIDGE}" counter drop
  iifname "{BRIDGE}" meta nfproto ipv6 counter drop
  oifname "{BRIDGE}" meta nfproto ipv6 counter drop
  iifname "{BRIDGE}" ip saddr != {net} counter drop
  iifname "{BRIDGE}" ct state invalid counter drop
  iifname "{BRIDGE}" ip daddr {group(ips)} tcp dport 993 ct state {{ new, established }} counter accept
{smtp_rules}
  iifname "{BRIDGE}" ip daddr {group(dns)} udp dport 53 ct state {{ new, established }} counter accept
  iifname "{BRIDGE}" ip daddr {group(dns)} tcp dport 53 ct state {{ new, established }} counter accept
  iifname "{BRIDGE}" counter drop
  oifname "{BRIDGE}" ip daddr {net} ct state {{ established, related }} counter accept
  oifname "{BRIDGE}" counter drop
 }}
 chain provider_input {{
  type filter hook input priority -10; policy accept;
  iifname "{BRIDGE}" counter drop
 }}
}}
'''
    return {'activation':'NOT_AUTHORIZED','network':NETWORK,'bridge':BRIDGE,
            'networkCreateArguments':['network','create','--driver','bridge','--subnet',str(net),'--gateway',str(gateway),'--opt','com.docker.network.bridge.name='+BRIDGE,'--opt','com.docker.network.bridge.enable_icc=false',NETWORK],
            'profiles':catalog,
            'dnsIPv4':dns,'firewall':rules,
            'requiredHostChecks':['unallocated subnet and bridge name','nftables forward/input hooks and Docker compatibility','approved resolver including Docker embedded DNS forwarding','all other tenant networks remain internal','no alternate default route','provider DNS and numeric allowlist exact match','IPv6 denial','negative host/private/metadata/unapproved endpoint probes','TLS hostname and certificate probes','firewall persistence and fail-closed startup ordering']}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('reviewed_profile',type=Path)
    a=p.parse_args()
    config=json.loads(a.reviewed_profile.read_text(),object_pairs_hook=unique)
    print(json.dumps(render_catalog(config) if 'profiles' in config else render(config),indent=2))

if __name__=='__main__':
    main()
