#!/bin/sh
rm -f storage/ready storage/localhost.db*
npx hardhat node --hostname 0.0.0.0 > /dev/null &
until node -e "fetch('http://127.0.0.1:8545',{method:'POST',headers:{'content-type':'application/json'},body:'{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"eth_chainId\",\"params\":[]}'}).then(()=>process.exit(0),()=>process.exit(1))"; do sleep 1; done
npx hardhat run scripts/demo.ts --network localhost && wait
