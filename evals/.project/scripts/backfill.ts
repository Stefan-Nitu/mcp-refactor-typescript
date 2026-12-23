import { getUser, listUsers } from '../src/users';
import { parseConfig } from '../src/utils';

const { currency } = parseConfig('{ "currency": "SEK" }');

for (const { id } of listUsers()) {
  console.log(`${getUser(id).email}: ${currency}`);
}
