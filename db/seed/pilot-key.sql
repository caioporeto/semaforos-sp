-- Chave da controladora CTRL-USP-01: só o hash SHA-256 (a chave em si fica com a equipe)
insert into controller_credentials (controller_id, key_prefix, key_hash)
select c.id, 'sk_ctrl_ae864494', decode('618b43620636c6bf2807d3548ebf31ca591b8e3e34c1865de4704d56e5e139de', 'hex')
from controllers c
where c.code = 'CTRL-USP-01'
  and not exists (select 1 from controller_credentials k
                  where k.key_hash = decode('618b43620636c6bf2807d3548ebf31ca591b8e3e34c1865de4704d56e5e139de', 'hex'));
