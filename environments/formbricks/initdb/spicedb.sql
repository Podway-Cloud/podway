-- First init only (docker-entrypoint-initdb.d): SpiceDB keeps its permission graph in its own database.
create database spicedb;
