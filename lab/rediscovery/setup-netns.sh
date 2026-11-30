#!/bin/sh
# A test LAN for the headless search (Linux, root, iproute2): a network namespace holding the
# stand-in hub at 10.77.0.77, joined by a virtual cable to this machine at 10.77.0.2. Every other
# address in 10.77.0.0/24 is empty, so packets to it get no answer (ARP fails), as on a real LAN.
#
#   sudo lab/rediscovery/setup-netns.sh        # create (replaces an existing one)
#   sudo lab/rediscovery/setup-netns.sh down   # remove
set -e
NS=p2plab
ip netns del "$NS" 2>/dev/null || true
ip link del p2plab0 2>/dev/null || true
[ "$1" = down ] && exit 0
ip netns add "$NS"
ip link add p2plab0 type veth peer name p2plab1
ip link set p2plab1 netns "$NS"
ip addr add 10.77.0.2/24 dev p2plab0
ip link set p2plab0 up
ip netns exec "$NS" ip addr add 10.77.0.77/24 dev p2plab1
ip netns exec "$NS" ip link set p2plab1 up
ip netns exec "$NS" ip link set lo up
echo "test LAN ready: this machine 10.77.0.2, hub namespace $NS at 10.77.0.77"
